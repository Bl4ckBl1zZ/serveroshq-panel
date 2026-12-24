/**
 * App\Http\Controllers\MachineServiceController (app/Http/Controllers/MachineServiceController.php):
 * one service on a machine: its page, its actions (start, stop, logs, console, remove...), the
 * Database tab, its label, icon and visibility, a clone of it, and its stored log lines.
 *
 *   show           GET    {workspace}/machines/{machine}/services/{service}[/{tab}]
 *   action         POST   {workspace}/machines/{machine}/services/{service}/actions      #[Audited]
 *   database       POST   {workspace}/machines/{machine}/services/{service}/database     #[Audited]
 *   databaseResult GET    {workspace}/machines/{machine}/services/{service}/database/{job}
 *   rename         PUT    {workspace}/machines/{machine}/services/{service}/label        #[Audited]
 *   hide           PUT    {workspace}/machines/{machine}/hidden-services                 #[Audited]
 *   muteLogs       PUT    {workspace}/machines/{machine}/services/{service}/logs         #[Audited]
 *   clone          POST   {workspace}/machines/{machine}/services/{service}/clone        #[Audited]
 *   updateIcon     POST   {workspace}/machines/{machine}/services/{service}/icon         #[NotAudited('Cosmetic')]
 *   destroyIcon    DELETE {workspace}/machines/{machine}/services/{service}/icon         #[NotAudited('Cosmetic')]
 *   logLines       GET    {workspace}/machines/{machine}/services/{service}/log-lines
 */
import crypto from 'node:crypto';
import { sql, type RawBuilder } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { Rule, Validator } from '@/server/laravel/validation';
import { report } from '@/server/log';
import { LockTimeoutException } from '@/server/laravel/cache';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectNode } from '@/server/models/ProjectNode';
import { ServiceSample } from '@/server/models/ServiceSample';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DatabaseConsole } from '@/server/support/Databases/DatabaseConsole';
import { AppDatabase } from '@/server/support/Deploys/AppDatabase';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppDomainChange } from '@/server/support/Deploys/AppDomainChange';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { AppPage } from '@/server/support/Deploys/AppPage';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { CommitMessages } from '@/server/support/Deploys/CommitMessages';
import { ContainerNames } from '@/server/support/Deploys/ContainerNames';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import { isRuntimeException } from '@/server/support/Deploys/php';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { SiteSwitches } from '@/server/support/Deploys/SiteSwitches';
import { FileJobs } from '@/server/support/Files/FileJobs';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { phpRound } from '@/server/support/Integrations/cloud';
import { DockerHubApps } from '@/server/support/Integrations/DockerHub/DockerHubApps';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { SecretRotation } from '@/server/support/Integrations/OpenBao/SecretRotation';
import { parseUrl } from '@/server/support/Integrations/php';
import { SentryReleases } from '@/server/support/Integrations/Sentry/SentryReleases';
import { escapeLike } from '@/server/support/Logs/LogDeletion';
import { LogStore } from '@/server/support/Logs/LogStore';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { ServiceClones } from '@/server/support/Machines/ServiceClones';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import { Placement } from '@/server/support/Projects/Placement';
import { ProjectFacts } from '@/server/support/Projects/ProjectFacts';
import { ExistingSites, type Site } from '@/server/support/Traffic/ExistingSites';
import { SiteTraffic } from '@/server/support/Traffic/SiteTraffic';
import { TrafficSwitch } from '@/server/support/Traffic/TrafficSwitch';
import { Inertia, inertia } from '../inertia';
import { back, redirect } from '../redirect';
import { MachineResource } from '../resources/MachineResource';
import { abort, abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { AppVersionController } from './AppVersionController';
import { RANGES as LOG_RANGES, isDatabaseError } from './LogController';

type Bag = Record<string, unknown>;
type Linked = { name: string; status: string | null; machine: string; sameMachine: boolean; logo: string | null; url: string | null };

export const audit: ControllerAudit = {
    show: NotAudited('Shows a service; nothing changes'),
    action: Audited,
    database: Audited,
    databaseResult: NotAudited('Reads the result of a query that was audited when it was sent'),
    rename: Audited,
    hide: Audited,
    muteLogs: Audited,
    clone: Audited,
    updateIcon: NotAudited('Cosmetic'),
    destroyIcon: NotAudited('Cosmetic'),
    logLines: NotAudited('Reads stored log lines'),
};

const RANGES: Record<string, number> = { '15m': 900, '1h': 3600, '6h': 21600, '24h': 86400 };

const MAX_POINTS = 120;

export const LOG_LINES = [100, 300, 1000];

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);
const detailsOf = (service: Bag): Bag => (isRecord(service.details) ? service.details : {});
const jobOf = (job: DaemonJob): Bag => {
    const command = isRecord(job.command) ? job.command : {};
    return isRecord(command.job) ? command.job : {};
};
const ltrimSlash = (s: string): string => s.replace(/^\/+/, '');
const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

function params(req: Parameters<Handler>[0]): { workspace: Workspace; machine: Machine; service: string } {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);

    return { workspace, machine, service: String(req.routeParameter('service') ?? '') };
}

export const show: Handler = async (req) => {
    const { workspace, machine, service: key } = params(req);
    const console = new ConsoleLock(req.session());

    let found = await find(machine, key);

    if (key.startsWith('docker:') && found.app !== null) {
        const query = req.url.search.slice(1);
        return redirect(workspace.url(`/machines/${machine.id}/services/app:${String(found.app)}`) + (query !== '' ? `?${query}` : ''));
    }

    const name = appName(found);
    const deploy = await AppVersionController.lastDeploy(machine, typeof found.name === 'string' ? found.name : null);
    let composeDomain = null;
    if (!deploy && name && detailsOf(found).compose_project === `serveros-${name}`) {
        const live = await AppDeploys.currentCandidates(machine, name).where('state', 'succeeded').first();
        const spec = live ? jobOf(live) : {};
        const web = Placement.composeWeb(Placement.containers(machine, name), name, spec);
        const domains = valuesOf(spec.domains);
        if (web && domains.length && (key === `app:${name}` || key === web.key)) {
            if (web.key !== found.key) found = await find(machine, String(web.key));
            composeDomain = { service: name, domains, port: spec.port, https: spec.https !== false };
        }
    }
    const service = String(found.key);

    const asked = String(req.queryParam('range') ?? '');
    const range = Object.hasOwn(RANGES, asked) ? asked : '1h';
    const seesConsole = await Gate.allows('manageMachines', workspace);
    const linked = await linkedDatabase(workspace, machine, found, deploy);
    const sites = typeof found.app === 'string'
        ? [TrafficRollup.siteOf(found.app)]
        : ExistingSites.forService(machine, found).sites.map((site) => String(site.site));
    const spec = deploy === null ? {} : jobOf(deploy);
    const domain = deploy ? { service: String(deploy.service), domains: valuesOf(spec.domains) } : composeDomain;
    const engine = DatabaseConsole.engine(found);
    const user = req.user<User>() as User;

    return inertia('workspace/ServiceShow', {
        workspace: await workspace.toPageProps(),
        machine: await new MachineResource(machine).resolve(),
        service: found,
        brand: deploy === null ? null : new ProjectFacts().kindOf(deploy),
        stack: await stack(workspace, machine, found, linked),
        linked,
        usage: () => usage(machine, sites),
        logs: () => logSummary(workspace, machine, found),
        messages: Inertia.defer(async () => (deploy === null ? {} : await messages(workspace, machine, String(deploy.service)))),
        stats: machine.serviceStatsNow()[service] ?? null,
        removable: removable(machine, found),
        clone: service.startsWith('docker:')
            ? {
                unavailable: await ServiceClones.unavailable(machine, found),
                name: ServiceClones.suggestedName(machine, String(found.app ?? found.name ?? 'service')),
                port: ServiceClones.freePort(machine),
            }
            : null,
        database: engine !== null && found.managed ? { engine } : null,
        inspect: service.startsWith('docker:') && (DaemonJobQueue.canInspect(machine) || (await DaemonJobQueue.inspectReleased()))
            ? { available: DaemonJobQueue.canInspect(machine) }
            : null,
        links: (Array.isArray(found.ports) ? found.ports : [])
            .map((port) => machine.localAddress(Math.trunc(Number(port)) || 0))
            .filter((link): link is string => link !== null && link !== ''),
        range,
        history: () => history(machine, service, RANGES[range]),
        jobs: async () => {
            const jobs = await DaemonJob.query()
                .where('machine_id', machine.id)
                .where('service', service)
                .whereIn('kind', ['service_action', 'service_logs', 'service_inspect', 'service_exec', 'service_remove', 'service_repair', 'service_clone', 'adopt'])
                .latest()
                .limit(30)
                .get();

            return jobs.map((job) => {
                const hidden = job.kind === 'service_exec' && !seesConsole;
                const sent = jobOf(job);
                let error: unknown = job.error ?? null;
                if (hidden && isRecord(error)) {
                    const { output_tail: _tail, ...rest } = error;
                    error = rest;
                }

                return {
                    id: job.id,
                    kind: job.kind,
                    action: sent.action ?? null,
                    command: hidden ? null : (sent.command ?? null),
                    state: job.state,
                    log: hidden ? [] : (job.log ?? []),
                    result: hidden ? null : (job.result ?? null),
                    error,
                    createdAt: job.created_at?.toIso8601String() ?? null,
                };
            });
        },
        composeDomain,
        app: deploy === null ? null : await appProps(workspace, machine, deploy, spec),
        deploy: name === null ? null : await AppPage.props(machine, name),
        deployHistory: Inertia.defer(async () => (name === null ? [] : await Promise.all((await AppDeploys.history(machine, name, 20)).map((job) => AppDeploys.row(job))))),
        cloudflare: domain === null || !(await CloudflareDns.make().connected(workspace.id))
            ? null
            : Inertia.defer(() => CloudflareDns.make().appProps(machine, domain.service, domain.domains)),
        dockerHub: deploy === null || ImageDeploy.of(spec) === null ? null : Inertia.defer(() => DockerHubApps.make().props(machine, String(deploy.service), seesConsole)),
        sentry: deploy === null
            ? null
            : Inertia.defer(async () => SentryReleases.props(machine, String(deploy.service), (await AppVersions.for(machine, String(deploy.service))).map((v) => v.commit))),
        siteTraffic: await siteTraffic(machine, found),
        commandsEnabled: Boolean(config('daemon.commands_enabled')),
        files: async () => ({
            places: await FileJobs.placesFor(machine, found),
            maxWrite: FileJobs.MAX_WRITE_BYTES,
            maxRead: FileJobs.MAX_READ_BYTES,
        }),
        consoleLock: async () => ({
            twoFactorEnabled: !(await console.requiresSetup(user)),
            authenticator: user.hasEnabledTwoFactorAuthentication(),
            passkey: await console.passkeyWorks(user),
            unlockedUntil: console.unlockedUntil()?.toIso8601String() ?? null,
            minutes: ConsoleLock.MINUTES,
        }),
    });
};

/**
 * The app's Secrets card, from the release that's live: after a rollback, its settings, not
 * the last deploy's. Null without an OpenBao connected, and then the release isn't looked up
 * at all.
 */
async function secretsProps(workspace: Workspace, machine: Machine, app: string): Promise<Bag | null> {
    if (!(await SecretReferences.usedBy(workspace))) return null;
    const release = await AppNodes.liveRelease(machine, app);

    return release === null ? null : SecretRotation.forApp(machine, app, isRecord(release.spec.env) ? release.spec.env : {}, release.id);
}

async function appProps(workspace: Workspace, machine: Machine, deploy: DaemonJob, spec: Bag): Promise<Bag> {
    const repo = String(spec.repo ?? '');
    const uploaded = repo.includes('/api/deploy-sources/');
    const app = String(deploy.service);
    const domains = valuesOf(spec.domains ?? []);
    const versions = await AppVersions.for(machine, app);

    return {
        service: deploy.service,
        port: typeof spec.port === 'number' && Number.isInteger(spec.port) ? spec.port : null,
        https: (spec.https ?? true) !== false,
        commit: spec.commit ?? null,
        fromUpload: uploaded,
        repo: uploaded ? null : (spec.repo ?? null),
        domains: spec.domains ?? [],
        mentions: AppVersionController.mentions(deploy),
        canMove: await AppDomainChange.possible(spec, workspace.id),
        deployedAt: deploy.created_at?.toIso8601String() ?? null,
        snapshotBefore: machine.snapshotsBeforeDeploy(app),
        deployOnPush: (await DeployOnPush.supports(workspace, typeof spec.repo === 'string' ? spec.repo : null)) ? DeployOnPush.setting(machine, app) : null,
        database: AppVersionController.databaseProps(machine, deploy),
        site: await SiteSwitches.props(machine, app, domains),
        traffic: await SiteTraffic.state(machine, app, domains),
        limits: AppVersionController.limitsProps(machine, deploy),
        secrets: await secretsProps(workspace, machine, app),
        versions: await Promise.all(versions.map(async (v) => {
            const job = jobOf(v.job);
            return {
                id: v.job.id,
                commit: v.commit,
                live: v.live,
                deployedAt: v.job.created_at?.toIso8601String() ?? null,
                by: await v.job.startedByName(),
                push: v.job.trigger === DeployOnPush.TRIGGER,
                repo: repoName(String(job.repo ?? '')) ?? ImageDeploy.of(job)?.reference.display() ?? null,
                data: v.restore.length > 0,
                dataAt: v.dataAt,
            };
        })),
        variables: (await AppSettings.make().readApp(machine, app)).names,
    };
}

/**
 * The Traffic tab of any service a site is tied to: a web server's own sites, or the sites
 * that pass requests on to an app. Null for a service with no tab.
 */
async function siteTraffic(machine: Machine, found: Bag): Promise<Bag | null> {
    if (typeof found.app === 'string') return null;
    const server = ExistingSites.serverOf(found);
    const { serves, sites } = ExistingSites.forService(machine, found);
    const ports = valuesOf(found.ports ?? []);
    const appLike = ['app', 'container', 'runtime', 'web_server', 'proxy'].includes(String(found.kind ?? ''))
        && (ports.length > 0 || typeof found.working_dir === 'string');
    if (!serves && sites.length === 0 && !appLike && server === null) return null;
    const numbers = await SiteTraffic.lastDay(machine);
    const zero = { requests: 0, errors: 0, clientErrors: 0, visitors: 0 };
    const rows = await Promise.all(sites.map(async (site: Site) => ({
        ...(await ExistingSites.state(machine, site)),
        label: ExistingSites.label(site),
        where: ExistingSites.where(site),
        lastDay: numbers[site.site] ?? zero,
    })));
    // Busiest first, as the machine's traffic table has them; no log last.
    const unlogged = (row: (typeof rows)[number]) => (isRecord(row.existing) ? (row.existing.unlogged ?? null) : null) !== null;
    rows.sort((a, b) => {
        const ua = unlogged(a) ? 1 : 0;
        const ub = unlogged(b) ? 1 : 0;
        if (ua !== ub) return ua - ub;
        if (a.lastDay.requests !== b.lastDay.requests) return b.lastDay.requests - a.lastDay.requests;
        return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
    });
    const current = DaemonJobQueue.canCountAnySite(machine);
    // Host nginx and Apache came first; everything else needs the newer daemon.
    const hostClassic = serves && (server === 'nginx' || server === 'apache') && ExistingSites.containerOf(found) === null;
    const needs = String(hostClassic ? config('daemon.existing_sites_traffic_since') : config('daemon.any_site_traffic_since'));
    const older = !(hostClassic ? ExistingSites.available(machine) : current);
    const blocked = await TrafficSwitch.blocked(machine);
    const update = older && rows.length === 0 && blocked === null
        ? __('Update the ServerOS daemon on :name to :version or later to count this service’s traffic.', { name: machine.name, version: `v${needs}` })
        : null;

    return {
        server: serves && server !== null ? ExistingSites.SERVERS[server] : null,
        role: serves ? 'server' : 'app',
        collecting: await TrafficSwitch.on(machine),
        blocked,
        update: typeof update === 'string' ? update : null,
        canAddFile: current && !serves,
        ports: ports.filter((p): p is number => typeof p === 'number' && Number.isInteger(p)),
        sites: rows,
    };
}

export const action: Handler = async (req) => {
    const { workspace, machine, service: key } = params(req);
    await Gate.authorize('manageMachines', workspace);
    const queue = DaemonJobQueue.make();
    const console = new ConsoleLock(req.session());
    const user = req.user<User>() as User;
    const found = await find(machine, key);
    const service = String(found.key);

    const data = await req.validate({
        action: ['required', Rule.in(['start', 'stop', 'restart', 'reload', 'logs', 'inspect', 'exec', 'adopt', 'remove', 'repair'])],
        lines: ['nullable', 'integer', 'between:10,5000'],
        command: ['required_if:action,exec', 'nullable', 'string', 'max:2000'],
        confirm: ['required_if:action,remove', 'nullable', 'string'],
        delete_data: ['nullable', 'boolean'],
        delete_adopted_volumes: ['nullable', 'boolean'],
    });
    const act = String(data.action);
    let deleteData = truthy(data.delete_data);
    const adopted = (found.origin ?? null) !== 'created';

    if (act === 'remove' && data.confirm !== found.name) {
        return json({ errors: { confirm: ['Type the service name to confirm.'] } }, 422);
    }
    if (act === 'inspect') {
        if (!service.startsWith('docker:')) return json({ error: 'Only containers have a config to show.' }, 409);
        if (!DaemonJobQueue.canInspect(machine)) {
            return json({ error: 'This machine’s daemon is too old to show container config. Update it with “sudo serverosd update” on the server.' }, 409);
        }
    } else if (act === 'remove' && !found.managed) {
        // Adopted first, below.
    } else if (act !== 'adopt' && !found.managed) {
        return json({ error: 'Adopt this service first so ServerOS can control it.' }, 409);
    }
    if ((act === 'exec' || act === 'repair') && !found.container) {
        return json({ error: 'That only works for container services.' }, 409);
    }
    // An app that never ran has nothing on the machine to remove: the panel forgets it.
    if (act === 'remove' && found.missing) {
        const app = String(found.name);
        let forgotten: boolean;
        try {
            forgotten = await AppDeploys.forget(machine, app);
        } catch (e) {
            if (e instanceof LockTimeoutException) return json({ error: 'A push deploy of it is being started. Try again in a moment.' }, 409);
            throw e;
        }
        if (!forgotten) {
            return json({ error: 'It’s deploying now. Cancel the deploy, or wait for it to finish, then remove it.' }, 409);
        }
        await Activity.record(workspace, 'service.remove', app, machine, null, { never_ran: true });

        return json({ removed: true });
    }
    if (act === 'remove' && !removable(machine, found)) {
        return json({ error: service.startsWith('systemd:')
            ? 'This machine’s daemon is too old to remove a systemd service. Update it with “sudo serverosd update” on the server.'
            : 'ServerOS can only remove containers and systemd services.' }, 409);
    }
    if (act === 'remove' && !found.container) deleteData = false;
    if (act === 'remove' && adopted && deleteData && !truthy(data.delete_adopted_volumes)) {
        return json({ errors: { delete_adopted_volumes: ['Tick the second box to delete the data of a service you adopted.'] } }, 422);
    }
    if (act === 'exec' && (await console.requiresSetup(user))) {
        return json({ error: 'Turn on two-factor authentication to use the console.', code: 'two_factor_required' }, 403);
    }
    if (act === 'exec' && !(await console.isUnlocked(user))) {
        return json({ error: 'Unlock the console with a two-factor code first.', code: 'console_locked' }, 423);
    }
    const reason = await queue.unavailable(machine, act === 'exec' ? 'service_exec' : null);
    if (reason !== null) return json({ error: reason }, 409);

    const [kind, job]: [string, Bag] = act === 'logs'
        ? ['service_logs', { type: 'service_logs', service, lines: data.lines === null || data.lines === undefined ? 300 : Math.trunc(Number(data.lines)) }]
        : act === 'inspect'
            ? ['service_inspect', { type: 'service_inspect', service }]
            : act === 'exec'
                ? ['service_exec', { type: 'service_exec', service, command: data.command, timeout_secs: 60 }]
                : act === 'adopt'
                    ? ['adopt', { type: 'adopt', service, dry_run: false }]
                    : act === 'repair'
                        ? ['service_repair', { type: 'service_repair', service }]
                        : act === 'remove'
                            ? ['service_remove', { type: 'service_remove', service, delete_data: deleteData, delete_adopted_volumes: adopted && deleteData }]
                            : ['service_action', { type: 'service_action', service, action: act }];

    // A copy of another machine's app changes only with that app.
    const refusal = await AppNodes.copyRefusal(machine, kind, job, service);
    if (refusal !== null) return json({ error: refusal }, 409);

    let record: DaemonJob;
    try {
        if (act === 'remove' && found.app !== null) {
            for (const older of Placement.containers(machine, String(found.app))) {
                if (older.key !== service && detailsOf(older).managed === 'true') {
                    await queue.queue(machine, user, 'service_remove', { type: 'service_remove', service: older.key, delete_data: false, delete_adopted_volumes: false }, String(older.key));
                }
            }
        }
        record = act === 'remove' && !found.managed
            ? await queue.queue(machine, user, 'adopt', { type: 'adopt', service, dry_run: false }, service, 300, { then: { kind, job, service } })
            : await queue.queue(machine, user, kind, job, service);
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 503);
        throw e;
    }
    // Removing or stopping an app stops its copies on other machines too, once that's on its way.
    try {
        await AppNodes.make().serviceAction(machine, found, act, user);
    } catch (e) {
        report(e);
    }

    return json({ jobId: record.id, state: 'queued' }, 202);
};

export const database: Handler = async (req) => {
    const { workspace, machine, service: key } = params(req);
    await Gate.authorize('manageMachines', workspace);
    const queue = DaemonJobQueue.make();
    const console = new ConsoleLock(req.session());
    const user = req.user<User>() as User;
    const found = await find(machine, key);
    const engine = DatabaseConsole.engine(found);

    const data = await req.validate({
        action: ['required', Rule.in(DatabaseConsole.ACTIONS)],
        // Not a connection string: psql would send the container's password wherever it pointed.
        database: ['nullable', 'string', 'max:128', 'not_regex:/[\\x00-\\x1f]/', 'not_regex:/=|^\\s*postgres(ql)?:/i'],
        // psql runs a query starting with \ as its own command (\! runs a shell).
        query: ['required_if:action,query', 'nullable', 'string', `max:${DatabaseConsole.MAX_QUERY}`, 'not_regex:/^\\s*\\\\/'],
        write: ['nullable', 'boolean'],
    }, {
        'database.not_regex': 'Give the database’s name only.',
        'query.not_regex': 'Backslash commands like \\d aren’t run here. Use SQL instead.',
    });

    if (engine === null) return json({ error: 'ServerOS can only open PostgreSQL, MySQL and MariaDB databases.' }, 409);
    const onHost = DatabaseConsole.onHost(found);
    if (onHost && !DaemonJobQueue.canQueryHostDatabases(machine)) {
        return json({ error: `Update the ServerOS daemon on ${machine.name} to open databases installed on the machine itself. Containers work on any version.` }, 409);
    }
    if (!found.managed) return json({ error: 'Adopt this service first so ServerOS can control it.' }, 409);
    if (await console.requiresSetup(user)) return json({ error: 'Turn on two-factor authentication to open databases.', code: 'two_factor_required' }, 403);
    if (!(await console.isUnlocked(user))) return json({ error: 'Unlock with a two-factor code first.', code: 'console_locked' }, 423);
    const reason = await queue.unavailable(machine, 'service_exec');
    if (reason !== null) return json({ error: reason }, 409);

    const write = truthy(data.write);
    const nonce = crypto.randomBytes(16).toString('hex');
    const db = typeof data.database === 'string' ? data.database : null;
    const query = typeof data.query === 'string' ? data.query : null;
    const act = String(data.action);
    // Its own kind keeps it off the machine's job list.
    const job = onHost
        ? DatabaseConsole.hostJob(engine, String(found.key), act, db, query, write, nonce)
        : {
            type: 'service_exec',
            service: String(found.key),
            command: DatabaseConsole.command(engine, act, db, query, write, nonce),
            timeout_secs: DatabaseConsole.TIMEOUT,
        };
    const meta: Bag = {};
    if (act === 'query') {
        meta.command = Array.from(String(data.query ?? '')).slice(0, 500).join('');
        if (db !== null) meta.database = db;
        meta.write = write;
    }

    let record: DaemonJob;
    try {
        record = await queue.queue(machine, user, 'database_query', job, String(found.key), DatabaseConsole.TIMEOUT + 30, { meta });
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 503);
        throw e;
    }

    return json({ jobId: record.id, state: 'queued' }, 202);
};

export const databaseResult: Handler = async (req) => {
    const { workspace, machine } = params(req);
    await Gate.authorize('manageMachines', workspace);
    const user = req.user<User>() as User;

    const record = await DaemonJob.query()
        .where('machine_id', machine.id)
        .where('user_id', user.id)
        .where('kind', 'database_query')
        .whereKey(String(req.routeParameter('job') ?? ''))
        .firstOrFail();

    const state = record.isStale() ? 'timed_out' : record.state;
    const result = record.finished_at !== null && record.finished_at !== undefined && state === 'succeeded' ? DatabaseConsole.result(record) : null;
    if (record.finished_at !== null && record.finished_at !== undefined) {
        // Rows are the customer's data: handed over once, not kept in the job.
        await record.forceFill({ log: [] }).saveQuietly();
    }
    let error: string | null = record.error === null || record.error === undefined
        ? null
        : String((isRecord(record.error) ? record.error.message : undefined) ?? 'The machine couldn’t run that.');
    if (state === 'succeeded' && result === null) error = 'The database’s answer couldn’t be read.';

    return json({ state, result, error: error === null ? null : { message: error } });
};

export const rename: Handler = async (req) => {
    const { workspace, machine, service: key } = params(req);
    await Gate.authorize('manageMachines', workspace);
    const found = await find(machine, key);

    const data = await req.validate({ label: ['nullable', 'string', 'max:60'] });
    const label = typeof data.label === 'string' ? data.label : null;
    const before = ServiceLabels.display(machine, found);
    await ServiceLabels.set(machine, found, label);
    const after = ServiceLabels.display((await machine.fresh()) ?? machine, found);

    if (before !== after) {
        await Activity.record(workspace, 'service.rename', after, machine, null, { from: before });
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

export const hide: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        services: ['required', 'array', 'min:1', 'max:500'],
        'services.*': ['required', 'string', 'max:300'],
        hidden: ['required', 'boolean'],
    });
    const hidden = truthy(data.hidden);

    const keys = [...new Set(valuesOf(data.services).map(String))];
    const found: Bag[] = [];
    for (const key of keys) found.push(await find(machine, key));
    const changed = found.filter((service) => ServiceLabels.isHidden(machine, service) !== hidden);
    if (changed.length === 0) {
        AuditContext.nothingChanged();

        return back();
    }

    await ServiceLabels.setHidden(machine, changed, hidden);
    const subject = changed.length === 1 ? ServiceLabels.display(machine, changed[0]) : `${changed.length} services`;
    await Activity.record(workspace, hidden ? 'service.hide' : 'service.unhide', subject, machine);

    return back();
};

export const muteLogs: Handler = async (req) => {
    const { workspace, machine, service: key } = params(req);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({ muted: ['required', 'boolean'] });
    const muted = truthy(data.muted);
    const found = await find(machine, key);

    if (ServiceLabels.logsMuted(machine, found) === muted) {
        AuditContext.nothingChanged();

        return back();
    }

    await ServiceLabels.setLogsMuted(machine, found, muted);
    await Activity.record(workspace, muted ? 'service.logs_mute' : 'service.logs_unmute', ServiceLabels.display(machine, found), machine);

    return back();
};

export const clone: Handler = async (req) => {
    const { workspace, machine, service } = params(req);
    await Gate.authorize('manageMachines', workspace);
    const queue = DaemonJobQueue.make();
    const found = await find(machine, service);

    const reason = await ServiceClones.unavailable(machine, found);
    if (reason !== null) return json({ error: reason }, 409);
    const data = await Validator.make(ServiceClones.normalise(req.all()), ServiceClones.rules(machine) as never).validate();

    let record: DaemonJob;
    try {
        const key = String(found.key);
        record = await queue.queue(machine, req.user<User>() as User, 'service_clone', ServiceClones.job(machine, key, data), key, 3600);
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 503);
        throw e;
    }

    return json({ jobId: record.id, state: 'queued' }, 202);
};

export const updateIcon: Handler = async (req) => {
    const { workspace, machine, service } = params(req);
    await Gate.authorize('manageMachines', workspace);
    const found = await find(machine, service);
    await req.validate({ icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });

    await ServiceLabels.setIcon(machine, found, req.file('icon'));

    return back();
};

export const destroyIcon: Handler = async (req) => {
    const { workspace, machine, service } = params(req);
    await Gate.authorize('manageMachines', workspace);

    await ServiceLabels.setIcon(machine, await find(machine, service), null);

    return back();
};

export const logLines: Handler = async (req) => {
    const { workspace, machine, service } = params(req);
    const found = await find(machine, service);
    const data = await req.validate({
        lines: ['nullable', 'integer', Rule.in(LOG_LINES)],
        range: ['nullable', Rule.in(Object.keys(LOG_RANGES))],
        q: ['nullable', 'string', 'max:200'],
        after: ['nullable', 'integer', 'min:0'],
    });
    const limit = data.lines === null || data.lines === undefined ? 300 : Math.trunc(Number(data.lines));
    const text = phpTrim(String(data.q ?? ''));
    const names = await logNames(machine, found);

    let lines: LogEntry[];
    try {
        const query = (await LogStore.entries(workspace)).where('machine_id', machine.id).whereIn('service', names);
        const range = typeof data.range === 'string' && data.range !== '' ? data.range : null;
        if (range !== null) query.where('logged_at', '>=', now().subMinutes(LOG_RANGES[range]).getTimestampMs());
        if (text !== '') query.whereLike('message', `%${escapeLike(text)}%`);
        if (data.after !== null && data.after !== undefined) query.where('id', '>', Math.trunc(Number(data.after)));
        lines = await query.orderByDesc('id').limit(limit + 1).get();
    } catch (e) {
        if (!isDatabaseError(e)) throw e;

        return json({ message: 'Can’t reach your log database right now. Try again in a minute.' }, 503);
    }

    return json({
        lines: lines.slice(0, limit).reverse().map((line) => ({
            id: line.id,
            at: line.logged_at,
            level: line.level,
            stream: line.stream,
            message: line.message,
        })),
        more: lines.length > limit,
        today: await logsToday(workspace, machine, found),
    });
};

/**
 * The names a service's lines are kept under. An app's container is named after the commit
 * it runs, so its earlier releases count too.
 */
async function logNames(machine: Machine, found: Bag): Promise<string[]> {
    const names = [ltrimSlash(String(found.name ?? ''))];
    const app = found.app ?? null;
    if (typeof app === 'string') {
        for (const container of Placement.containers(machine, app)) names.push(ltrimSlash(String(container.name ?? '')));
        const deploys = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('service', app)
            .where('state', 'succeeded')
            .latest()
            .limit(20)
            .get();
        for (const deploy of deploys) {
            const commit = String(jobOf(deploy).commit ?? '');
            if (/^[0-9a-f]{12}/.test(commit)) {
                names.push(`serveros-${app}-${commit.slice(0, 12)}`);
                names.push(`serveros-${app}-${commit.slice(0, 12)}-b`);
            }
        }
    }

    return [...new Set(names.filter((name) => name !== ''))];
}

async function logSummary(workspace: Workspace, machine: Machine, found: Bag): Promise<Bag> {
    const names = await logNames(machine, found);
    let stored: boolean;
    try {
        stored = names.length > 0 && (await (await LogStore.entries(workspace)).where('machine_id', machine.id).whereIn('service', names).exists());
    } catch (e) {
        if (!isDatabaseError(e)) throw e;
        stored = true;
    }

    return {
        today: await logsToday(workspace, machine, found),
        stored,
        shipping: (await MachinePolicies.for(machine)).logs && !(found.logsMuted ?? false),
        retentionDays: workspace.logRetentionDays(),
        names,
    };
}

async function logsToday(workspace: Workspace, machine: Machine, found: Bag): Promise<number | null> {
    try {
        const names = await logNames(machine, found);
        if (names.length === 0) return 0;
        const db = await LogStore.counts(workspace);
        const row = (await db
            .selectFrom('log_counts')
            .where('machine_id', '=', machine.id)
            .where('service', 'in', names)
            .where('minute', '>=', now().utc().startOfDay().getTimestampMs())
            .select(sql`sum(n)`.as('n'))
            .executeTakeFirst()) as { n: unknown } | undefined;

        return Math.trunc(Number(row?.n ?? 0)) || 0;
    } catch (e) {
        if (!isDatabaseError(e)) throw e;

        return null;
    }
}

/**
 * Requests a minute and response times over the last hour, from the proxy's counts for the
 * service's sites. Null when none are counted.
 */
async function usage(machine: Machine, sites: string[]): Promise<{ requests: number; p50: number | null; p95: number | null } | null> {
    if (sites.length === 0) return null;
    const raw = (s: RawBuilder<unknown>) => s;
    const row = (await TrafficRollup.query()
        .where('machine_id', machine.id)
        .whereIn('site', sites)
        .where('seconds', TrafficRollup.MINUTE)
        .where('bucket', '>=', Math.floor(now().getTimestamp() / 60) * 60 - 3600)
        .select(
            raw(sql`count(*) as buckets`),
            raw(sql`sum(requests) as requests`),
            raw(sql`sum(case when p50_ms is null then 0 else p50_ms * requests end) as p50_sum`),
            raw(sql`sum(case when p50_ms is null then 0 else requests end) as p50_weight`),
            raw(sql`sum(case when p95_ms is null then 0 else p95_ms * requests end) as p95_sum`),
            raw(sql`sum(case when p95_ms is null then 0 else requests end) as p95_weight`),
        )
        .toKysely()
        .executeTakeFirst()) as Record<string, unknown> | undefined;
    if (row === undefined || Math.trunc(Number(row.buckets ?? 0)) === 0) return null;
    const weighted = (sum: unknown, weight: unknown): number | null => (Number(weight ?? 0) > 0 ? phpRound(Number(sum ?? 0) / Number(weight), 1) : null);

    return {
        requests: Math.round(Math.trunc(Number(row.requests ?? 0)) / 60),
        p50: weighted(row.p50_sum, row.p50_weight),
        p95: weighted(row.p95_sum, row.p95_weight),
    };
}

/** The database the app is connected to: through its project, on any machine, or the one on this machine its settings point at. */
async function linkedDatabase(workspace: Workspace, machine: Machine, _found: Bag, deploy: DaemonJob | null): Promise<Linked | null> {
    if (deploy === null) return null;
    const node = await ProjectNode.query().where('machine_id', machine.id).where('name', deploy.service).where('kind', 'app').first();
    let link: ProjectLink | null = null;
    if (node !== null) {
        const links = await ProjectLink.query().where('app_node_id', node.id).where('state', 'applied').with('resource.machine').get();
        for (const candidate of links) {
            if ((await candidate.related<ProjectNode>('resource')).kind === 'database') {
                link = candidate;
                break;
            }
        }
    }
    if (link !== null) {
        const resource = await link.related<ProjectNode>('resource');
        const resourceMachine = await resource.related<Machine>('machine');
        const container = Placement.containers(resourceMachine, resource.name)[0] ?? null;

        return {
            name: resource.name,
            status: container !== null ? String(container.status ?? '') : null,
            machine: resourceMachine.name,
            sameMachine: resource.machine_id === machine.id,
            logo: resource.template ?? (container !== null ? ((detailsOf(container).image as string | undefined) ?? null) : null),
            url: container !== null ? workspace.url(`/machines/${resource.machine_id}/services/${await AppReleases.routeKey(resourceMachine, container)}`) : null,
        };
    }

    const spec = jobOf(deploy);
    const current = AppDatabase.for(machine, String(deploy.service), isRecord(spec.env) ? spec.env : {});
    if (current === null) return null;

    return {
        name: ServiceLabels.display(machine, current),
        status: String(current.status ?? ''),
        machine: machine.name,
        sameMachine: true,
        logo: String(detailsOf(current).image ?? current.name ?? ''),
        url: workspace.url(`/machines/${machine.id}/services/${await AppReleases.routeKey(machine, current)}`),
    };
}

/** The rest of the service's stack on this machine: its project's other parts, or the other services of its Compose project. */
async function stack(workspace: Workspace, machine: Machine, found: Bag, linked: Linked | null): Promise<Bag | null> {
    const compose = detailsOf(found).compose_project ?? null;
    const name = found.app ?? (typeof compose === 'string' && compose.startsWith('serveros-') ? compose.slice(9) : null);
    const node = typeof name === 'string'
        ? await ProjectNode.query().with('project').where('machine_id', machine.id).where('name', name).first()
        : null;

    if (node !== null) {
        const members: Bag[] = [];
        const query = ProjectNode.query()
            .where('project_id', node.project_id)
            .where('machine_id', machine.id)
            .whereKeyNot(node.id);
        if (node.environment_id !== null && node.environment_id !== undefined) query.where('environment_id', node.environment_id);
        const others = await query.orderBy('name').get();
        for (const other of others) {
            const container = Placement.containers(machine, other.name)[0] ?? null;
            if (container === null || other.name === (linked?.name ?? null)) continue;
            members.push(await member(workspace, machine, container, other.name, other.template ?? null));
        }
        const project = await node.related<Project>('project');

        return { kind: 'project', name: project.name, url: workspace.url(`/projects/${project.uid}`), members };
    }

    if (typeof compose !== 'string' || compose === '') return null;
    const members: Bag[] = [];
    for (const service of valuesOf(machine.inventory?.services ?? [])) {
        if (isRecord(service) && detailsOf(service).compose_project === compose && (service.key ?? null) !== found.key) {
            members.push(await member(workspace, machine, service, ServiceLabels.display(machine, service), null));
        }
    }

    return { kind: 'compose', name: name ?? compose, url: null, members };
}

async function member(workspace: Workspace, machine: Machine, service: Bag, name: string, template: string | null): Promise<Bag> {
    const image = detailsOf(service).image;

    return {
        name: ServiceLabels.for(machine, service) ?? name,
        status: typeof service.status === 'string' ? service.status : null,
        logo: template ?? (typeof image === 'string' ? image : String(service.name ?? '')),
        url: workspace.url(`/machines/${machine.id}/services/${await AppReleases.routeKey(machine, service)}`),
    };
}

async function messages(workspace: Workspace, machine: Machine, app: string): Promise<Record<string, string>> {
    const byRepo = new Map<string, string[]>();
    for (const version of await AppVersions.for(machine, app)) {
        const repo = String(jobOf(version.job).repo ?? '');
        byRepo.set(repo, [...(byRepo.get(repo) ?? []), version.commit]);
    }
    const out: Record<string, string> = {};
    for (const [repo, commits] of byRepo) {
        for (const [commit, message] of Object.entries(await CommitMessages.for(workspace, repo, commits))) out[commit] = message;
    }

    return out;
}

function repoName(repo: string): string | null {
    if (repo === '' || repo.includes('/api/deploy-sources/')) return null;
    const parts = parseUrl(repo);
    const path = (parts?.path ?? repo.replace(/^[^:]+:/, '')).replace(/^\/+|\/+$/g, '');
    const bare = path.replace(/\.git$/, '');

    return bare === '' || bare === '0' ? repo : bare;
}

/** The service by its key, with what the page needs to know about it; 404 when it isn't there. */
async function find(machine: Machine, key: string): Promise<Bag> {
    let service: Bag | null = null;
    if (key.startsWith('app:')) {
        const app = key.slice(4);
        // An app's live release, a container of its Compose stack, or its page with none yet.
        service = (await AppReleases.find(machine, app)) ?? Placement.containers(machine, app)[0] ?? (await notRunning(machine, app));
    } else {
        for (const candidate of valuesOf(machine.inventory?.services ?? [])) {
            if (isRecord(candidate) && (candidate.key ?? null) === key) {
                service = candidate;
                break;
            }
        }
    }
    if (service === null) abort(404);
    const release = AppReleases.parse(typeof service.name === 'string' ? service.name : null);

    return {
        ...service,
        app: release !== null && Object.hasOwn(await AppReleases.live(machine), release.app) ? release.app : null,
        missing: Boolean(service.missing ?? false),
        label: ServiceLabels.for(machine, service),
        found: ContainerNames.found(service),
        icon: ServiceLabels.iconUrl(machine, service),
        managed: detailsOf(service).managed === 'true',
        hidden: ServiceLabels.isHidden(machine, service),
        logsMuted: ServiceLabels.logsMuted(machine, service),
        container: String(service.key ?? '').startsWith('docker:'),
    };
}

/** The app a service belongs to, by its release's name: also an app whose latest deploy failed, and one with no container yet. */
function appName(found: Bag): string | null {
    if (found.missing === true) return String(found.name);
    if (typeof found.app === 'string') return found.app;
    // A container of an app run from its repository's Compose file.
    const project = String(detailsOf(found).compose_project ?? '');
    if (project.startsWith('serveros-')) return project.slice('serveros-'.length);
    const release = AppReleases.parse(typeof found.name === 'string' ? found.name : null);

    return release?.app ?? null;
}

/** An app ServerOS deployed that has no container on the machine: its page still opens. */
async function notRunning(machine: Machine, app: string): Promise<Bag | null> {
    if ((await AppDeploys.current(machine, app)) === null || Placement.containers(machine, app).length > 0) return null;

    return {
        key: `app:${app}`,
        name: app,
        kind: 'app',
        manager: 'docker',
        status: 'not_deployed',
        ports: [],
        details: { managed: 'true' },
        missing: true,
    };
}

async function history(machine: Machine, service: string, window: number): Promise<{ ts: number; cpu: number | null; mem: number | null; rx: number | null; tx: number | null }[]> {
    const since = now().getTimestamp() - window;
    const bucket = Math.max(15, Math.ceil(window / MAX_POINTS));

    const rows = await ServiceSample.query()
        .where('machine_id', machine.id)
        .where('service', service)
        .where('ts', '>=', since)
        .orderBy('ts')
        .select('ts', 'cpu', 'mem_used', 'net_rx', 'net_tx')
        .get();

    const groups = new Map<number, ServiceSample[]>();
    for (const row of rows) {
        const at = Math.floor(Number(row.ts) / bucket);
        groups.set(at, [...(groups.get(at) ?? []), row]);
    }
    const avg = (group: ServiceSample[], column: 'cpu' | 'mem_used'): number | null => {
        const values = group.map((s) => s[column]).filter((v) => v !== null && v !== undefined).map(Number);
        return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
    };

    const points: { ts: number; cpu: number | null; mem: number | null; rx: number | null; tx: number | null }[] = [];
    let previous: ServiceSample | null = null;
    for (const group of groups.values()) {
        const last = group[group.length - 1];
        let rx: number | null = null;
        let tx: number | null = null;
        if (previous !== null && Number(last.ts) > Number(previous.ts) && last.net_rx !== null && last.net_rx !== undefined && previous.net_rx !== null && previous.net_rx !== undefined) {
            const seconds = Number(last.ts) - Number(previous.ts);
            rx = Math.max(0, Number(last.net_rx) - Number(previous.net_rx)) / seconds;
            tx = Math.max(0, Number(last.net_tx ?? 0) - Number(previous.net_tx ?? 0)) / seconds;
        }
        previous = last;
        const cpu = avg(group, 'cpu');
        const mem = avg(group, 'mem_used');

        points.push({
            ts: Math.trunc(Number(last.ts)),
            cpu: cpu === null ? null : phpRound(cpu, 2),
            mem: mem === null ? null : Math.trunc(mem),
            rx: rx === null ? null : phpRound(rx, 1),
            tx: tx === null ? null : phpRound(tx, 1),
        });
    }

    return points;
}

function removable(machine: Machine, found: Bag): boolean {
    const key = String(found.key ?? '');

    return found.container === true
        || found.missing === true
        || (key.startsWith('systemd:') && DaemonJobQueue.canRemoveSystemd(machine));
}

/** (bool) of a validated boolean: true, 1, '1', 'true', 'on', 'yes'. */
function truthy(value: unknown): boolean {
    return value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

// Exported for the services list and MCP tools that find a service the same way.
export const MachineServiceFind = { find, appName };

