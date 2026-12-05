/**
 * App\Http\Controllers\MachineTrafficController (app/Http/Controllers/MachineTrafficController.php):
 * traffic counted from the access logs: the machine's switch, its list of sites, each app's
 * numbers for its Traffic tab, and the sites of the machine's own web servers, with response
 * times for one, a log of ServerOS's own for one that writes none (and taking it out again),
 * and log files set by hand, on request.
 *
 *   update      PUT    machines/{machine}/traffic                       #[Audited]
 *   show        GET    machines/{machine}/traffic/{job}
 *   report      GET    machines/{machine}/apps/{service}/traffic
 *   sites       GET    machines/{machine}/traffic/sites
 *   site        GET    machines/{machine}/sites/{site}/traffic
 *   timing      POST   machines/{machine}/sites/{site}/timing           #[Audited]
 *   timingJob   GET    machines/{machine}/sites/{site}/timing/{job}
 *   logging     POST   machines/{machine}/sites/{site}/logging          #[Audited]
 *   loggingJob  GET    machines/{machine}/sites/{site}/logging/{job}
 *   addFile     POST   machines/{machine}/traffic/files                 #[Audited]
 *   removeFile  DELETE machines/{machine}/traffic/files/{site}          #[Audited]
 *   fileJob     GET    machines/{machine}/traffic/files/{job}
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { isRuntimeException } from '@/server/support/Deploys/php';
import { ExistingSites, type Site } from '@/server/support/Traffic/ExistingSites';
import { SiteTraffic } from '@/server/support/Traffic/SiteTraffic';
import { TrafficSwitch } from '@/server/support/Traffic/TrafficSwitch';
import type { Request } from '../Request';
import { abortIf, abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';
import { AppVersionController } from './AppVersionController';

export const audit: ControllerAudit = { update: Audited, timing: Audited, logging: Audited, addFile: Audited, removeFile: Audited };

type Bag = Record<string, unknown>;

const parts = (req: Request): [Workspace, Machine] => [req.routeParameter<Workspace>('workspace'), req.routeParameter<Machine>('machine')];

const str = (v: unknown): string => (v === null || v === undefined || v === false ? '' : typeof v === 'object' ? 'Array' : String(v));

/** A job's state for polling: its state (stale when it went quiet), result and error. */
const progress = (job: DaemonJob): Bag => ({ state: job.isStale() ? 'stale' : job.state, result: job.result, error: job.error });

const jobSite = (job: DaemonJob): unknown => ((job.command as Bag | null)?.job as Bag | undefined)?.site ?? null;

async function availableSite(machine: Machine, site: string): Promise<Site | null> {
    return ExistingSites.available(machine) ? ExistingSites.find(machine, site) : null;
}

/** catch (RuntimeException $e) => 409 {error}. */
async function queued(run: () => Promise<DaemonJob>): Promise<DaemonJob | JsonResponse> {
    try {
        return await run();
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 409);
        throw e;
    }
}

const isJob = (v: DaemonJob | JsonResponse): v is DaemonJob => typeof (v as DaemonJob).isStale === 'function';

export const update: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    await req.validate({ enabled: ['required', 'boolean'] });
    const enabled = req.boolean('enabled');

    const record = await queued(async () => (await TrafficSwitch.make()).set(machine, req.user<User>() as User, enabled));
    if (!isJob(record)) return record;

    return json({ jobId: record.id, traffic: await TrafficSwitch.props((await machine.fresh()) ?? machine) }, 202);
};

export const show: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && job.kind === TrafficSwitch.KIND, 404);

    return json({ state: job.isStale() ? 'stale' : job.state, error: job.error, traffic: await TrafficSwitch.props((await machine.fresh()) ?? machine) });
};

export const report: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    const service = str(req.routeParameter('service'));
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404);

    return json({
        ...(await SiteTraffic.state(machine, service, await SiteTraffic.domains(machine, service))),
        ...(await SiteTraffic.report(machine, service, str(req.query.range ?? '24h'))),
    });
};

/** Every site the machine counts, with its last 24 hours. */
export const sites: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    abortUnless(machine.workspace_id === workspace.id, 404);

    return json({
        collecting: await TrafficSwitch.on(machine),
        blocked: await TrafficSwitch.blocked(machine),
        existing: ExistingSites.available(machine),
        sites: await SiteTraffic.sites(machine),
    });
};

/** One site of the machine's own web server: the same report as an app's. */
export const site: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    abortUnless(machine.workspace_id === workspace.id, 404);
    const found = await availableSite(machine, str(req.routeParameter('site')));
    abortIf(found === null, 404);

    return json({
        ...(await ExistingSites.state(machine, found!)),
        ...(await SiteTraffic.reportSite(machine, found!.site, str(req.query.range ?? '24h'))),
    });
};

/**
 * Response times for one site of the machine's own web server. Without `apply` the machine
 * only says which lines it would add, and where; with it, it adds them.
 */
export const timing: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    await req.validate({ apply: ['required', 'boolean'] });
    const apply = req.boolean('apply');
    const found = await availableSite(machine, str(req.routeParameter('site')));
    abortIf(found === null, 404);
    if (found!.copy || found!.timed) return json({ error: __('This site’s log already has response times.') }, 409);

    const user = req.user<User>() as User;
    const record = await queued(() => DaemonJobQueue.make().queue(machine, user, 'traffic_timing', { type: 'traffic_timing', site: found!.site, apply }, null, 180));
    if (!isJob(record)) return record;
    if (apply) {
        await Activity.record(machine.workspace_id, 'machine.traffic_timing', machine.name, machine, user, { site: ExistingSites.label(found!) });
    } else {
        // Only asks the machine what it would add.
        AuditContext.nothingChanged();
    }

    return json({ jobId: record.id }, 202);
};

/**
 * Starts (`add`) or stops (`remove`) ServerOS's own log for one site of the machine's own web
 * servers. Without `apply` the machine only says which lines it would add or take out, and
 * where; with it, it does.
 */
export const logging: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({ action: ['required', 'in:add,remove'], apply: ['required', 'boolean'] });
    const found = await availableSite(machine, str(req.routeParameter('site')));
    abortIf(found === null, 404);
    if (!DaemonJobQueue.canCountAnySite(machine)) return json({ error: ExistingSites.updateNote(machine) }, 409);
    if (!found!.editable) {
        return json(
            {
                error:
                    found!.container !== null
                        ? __('This site’s server runs in the container :name, so ServerOS won’t change its config. Turn on its access log in the container’s config instead.', { name: found!.container })
                        : __('This site’s config isn’t a file ServerOS can change.'),
            },
            409,
        );
    }
    const action = String(data.action);
    const add = action === 'add';
    if (add && found!.copy) return json({ error: __('ServerOS already logs this site.') }, 409);
    if (!add && !found!.copy) return json({ error: __('ServerOS hasn’t added anything to this site’s config.') }, 409);
    const apply = req.boolean('apply');

    const user = req.user<User>() as User;
    const record = await queued(() => DaemonJobQueue.make().queue(machine, user, 'traffic_logging', { type: 'traffic_logging', site: found!.site, action, apply }, null, 180));
    if (!isJob(record)) return record;
    if (apply) {
        await Activity.record(machine.workspace_id, 'machine.traffic_logging', machine.name, machine, user, { site: ExistingSites.label(found!), action });
    } else {
        AuditContext.nothingChanged();
    }

    return json({ jobId: record.id }, 202);
};

export const loggingJob: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && job.kind === 'traffic_logging' && jobSite(job) === str(req.routeParameter('site')), 404);

    return json(progress(job));
};

/** Counts a log file an app writes itself, for an app with no web server in front. Read-only, like the web servers' own logs. */
export const addFile: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        name: ['required', 'string', 'max:60', 'regex:/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/'],
        path: ['required', 'string', 'max:500', 'regex:/^\\/[^\\0]*$/', 'not_regex:/^\\/+(proc|sys|dev)(\\/|$)|\\/\\.\\.?(\\/|$)/'],
    });
    if (!DaemonJobQueue.canCountAnySite(machine)) return json({ error: ExistingSites.updateNote(machine) }, 409);

    const user = req.user<User>() as User;
    const name = String(data.name);
    const record = await queued(() => DaemonJobQueue.make().queue(machine, user, 'traffic_source', { type: 'traffic_source', action: 'add', name, path: String(data.path) }, null, 60));
    if (!isJob(record)) return record;
    await Activity.record(machine.workspace_id, 'machine.traffic_file', machine.name, machine, user, { name, action: 'add' });

    return json({ jobId: record.id }, 202);
};

export const removeFile: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const found = ExistingSites.find(machine, str(req.routeParameter('site')));
    abortIf(found === null || !found.manual, 404);

    const user = req.user<User>() as User;
    const record = await queued(() => DaemonJobQueue.make().queue(machine, user, 'traffic_source', { type: 'traffic_source', action: 'remove', name: found!.site }, null, 60));
    if (!isJob(record)) return record;
    await Activity.record(machine.workspace_id, 'machine.traffic_file', machine.name, machine, user, { name: ExistingSites.label(found!), action: 'remove' });

    return json({ jobId: record.id }, 202);
};

export const fileJob: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && job.kind === 'traffic_source', 404);

    return json(progress(job));
};

export const timingJob: Handler = async (req) => {
    const [workspace, machine] = parts(req);
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && job.kind === 'traffic_timing' && jobSite(job) === str(req.routeParameter('site')), 404);

    return json(progress(job));
};
