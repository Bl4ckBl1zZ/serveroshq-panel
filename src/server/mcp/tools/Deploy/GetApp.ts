/** App\Mcp\Tools\Deploy\GetApp (get_app). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppDomainChange } from '@/server/support/Deploys/AppDomainChange';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { AppSchedules } from '@/server/support/Deploys/AppSchedules';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployHooks } from '@/server/support/Deploys/DeployHooks';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { SiteSwitches } from '@/server/support/Deploys/SiteSwitches';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

type Bag = Record<string, unknown>;

const isRecord = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : isRecord(v) ? Object.values(v) : []);
const specOf = (job: DaemonJob | null | undefined): Bag | null => {
    const spec = isRecord(job?.command) ? (job!.command as Bag).job : null;
    return isRecord(spec) ? spec : null;
};

export class GetApp extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\GetApp';
    protected readonly toolName = 'get_app';

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()] } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);

        const live = await Deploys.lastDeploy(machine, app);
        const recent = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).with('user').latest().limit(5).get();
        for (const job of recent) job.setRelation('machine', machine);
        const spec = specOf(live ?? recent[0]) ?? {};
        const repo = String(spec.repo ?? '');
        const fromCode = repo !== '';
        const upload = await Deploys.upload(repo);
        const domains = listOf(spec.domains);
        const port = spec.port !== undefined && spec.port !== null ? Math.trunc(Number(spec.port)) : null;
        const liveIds: Record<string, string> = live === null ? {} : { [app]: live.id };
        const liveSpec = specOf(live);
        const latest = await AppDeploys.spec(machine, app);
        const health = isRecord(spec.health) ? spec.health : {};
        const pushSetting = DeployOnPush.setting(machine, app);

        let site: Bag | null = null;
        if (fromCode) {
            const { job: _job, ...rest } = await SiteSwitches.props(machine, app, domains);
            site = rest;
        }
        let deployHook: Bag | null = null;
        if (AppDeploys.isApp(latest) && !Deploys.fromUpload(repo)) {
            const { hint: _hint, ...rest } = await DeployHooks.props(machine, app);
            deployHook = rest;
        }

        return {
            app,
            machine: { id: machine.id, name: machine.name },
            kind: fromCode ? 'app' : 'stack',
            live:
                live === null
                    ? null
                    : {
                          deployId: live.id,
                          commit: fromCode ? (liveSpec?.commit ?? null) : null,
                          deployedAt: live.created_at?.toIso8601String() ?? null,
                          by: await live.startedByName(),
                      },
            source: !fromCode ? null : Deploys.fromUpload(repo) ? { type: 'upload', filename: upload?.filename ?? null, stillOnHand: upload?.usable() ?? false } : { type: 'git', repo },
            domains,
            url: domains.length > 0 ? `https://${String(domains[0])}` : port !== null ? machine.localAddress(port) : null,
            port,
            healthPath: health.path ?? null,
            settings: Object.keys(isRecord(spec.env) || Array.isArray(spec.env) ? (spec.env as Bag) : {}).map(String),
            settingsMentioningDomain: live !== null && fromCode ? AppVersionController.mentions(live) : [],
            canDeployNewVersion: fromCode && live !== null,
            canChangeDomain: live !== null && AppDeploys.isApp(liveSpec) && (await AppDomainChange.possible(liveSpec ?? {}, context.workspace.id)),
            services: await this.services(context, machine, app, fromCode),
            versions: fromCode ? await this.versions(machine, app, live) : [],
            snapshotBeforeDeploy: machine.snapshotsBeforeDeploy(app),
            deployOnPush: pushSetting,
            site,
            limits: fromCode && live !== null ? AppVersionController.limitsProps(machine, live) : null,
            database: fromCode && live !== null ? AppVersionController.databaseProps(machine, live) : null,
            rollback: fromCode
                ? (await AppVersions.for(machine, app)).map((v) => ({ commit: v.commit, live: v.live, withData: listOf(v.restore).length > 0, dataFrom: v.dataAt }))
                : [],
            recentDeploys: await Promise.all(recent.map((job) => Deploys.present(job, context, liveIds))),
            build: latest === null ? null : BuildSettings.fromSpec(latest).toArray(await AppSettings.managedNames(machine, app)),
            branch: fromCode && !Deploys.fromUpload(repo) ? pushSetting.branch : null,
            lastFailure: await AppDeploys.lastFailure(machine, app),
            deployHook,
            schedules: await AppSchedules.props(machine, app),
            pageUrl: context.url(fromCode ? `/machines/${machine.id}/services/app:${app}` : `/machines/${machine.id}`),
            note: live === null ? 'No deploy of it has succeeded yet: recentDeploys shows how the latest went.' : null,
        };
    }

    private async services(context: McpContext, machine: Machine, app: string, fromCode: boolean): Promise<Bag[]> {
        if (fromCode) {
            const found = await AppReleases.find(machine, app);
            return found === null ? [] : [Present.service(machine, await context.describeService(machine, found), context)];
        }
        const out: Bag[] = [];
        for (const s of await context.services(machine)) {
            if (((s.details ?? {}) as Bag).compose_project === `serveros-${app}`) out.push(Present.service(machine, await context.describeService(machine, s), context));
        }

        return out;
    }

    private async versions(machine: Machine, app: string, live: DaemonJob | null): Promise<Bag[]> {
        const containers: Record<string, unknown> = {};
        for (const service of listOf(machine.inventory?.services)) {
            const release = isRecord(service) ? AppReleases.parse(typeof service.name === 'string' ? service.name : null) : null;
            if (release !== null && release.app === app) containers[release.commit] = (service as Bag).status ?? 'unknown';
        }
        const jobs = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).where('state', 'succeeded').with('user').latest().limit(10).get();
        const out: Bag[] = [];
        for (const job of jobs) {
            const spec = specOf(job);
            if (!AppDeploys.isApp(spec)) continue;
            const commit = String(spec!.commit ?? '');
            const repo = String(spec!.repo ?? '');
            out.push({
                deployId: job.id,
                commit,
                live: job.id === live?.id,
                deployedAt: job.created_at?.toIso8601String() ?? null,
                by: await job.startedByName(),
                source: Deploys.fromUpload(repo) ? 'upload' : 'git',
                repo: Deploys.publicRepo(repo),
                domains: listOf(spec!.domains),
                container: containers[commit.slice(0, 12)] ?? null,
            });
        }

        return out;
    }
}
