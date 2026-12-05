/**
 * App\Support\Deploys\AppPage (app/Support/Deploys/AppPage.php): what the app's page shows about
 * how it's deployed, from its latest deploy (failed or not), so every setting can be fixed after
 * a first deploy that didn't work.
 */
import { config } from '@/server/laravel/config';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import { AppDeploys } from './AppDeploys';
import { AppNodes } from './AppNodes';
import { AppReleases } from './AppReleases';
import { AppSchedules } from './AppSchedules';
import { BuildSettings } from './BuildSettings';
import { DeployHooks } from './DeployHooks';
import { DeployOnPush } from './DeployOnPush';
import { isRecord } from './php';

type Bag = Record<string, unknown>;

export const AppPage = {
    /** Null when it was never deployed as an app. */
    async props(machine: Machine, app: string): Promise<Bag | null> {
        const current = await AppDeploys.current(machine, app);
        const spec = await AppDeploys.spec(machine, app);
        if (current === null || spec === null) return null;
        const repo = String(spec.repo ?? '');
        const source = AppDeploys.isImage(spec) ? 'image' : repo.includes('/api/deploy-sources/') ? 'upload' : 'git';
        const upload = source === 'upload' ? await DeploySource.fromRepoUrl(repo) : null;
        const settings = BuildSettings.fromSpec(spec);
        const isNew = DaemonJobQueue.canDeployBuild(machine);
        const busy = await AppDeploys.busy(machine, app);
        const builds = [BuildSettings.RAILPACK, BuildSettings.DOCKERFILE, BuildSettings.TEMPLATE].includes(settings.method);
        const push = DeployOnPush.repoName(repo);
        const domains = spec.domains;

        return {
            service: app,
            source,
            repo: source === 'git' ? repo : null,
            upload: upload === null ? null : { filename: upload.filename, usable: upload.usable() },
            branch: source === 'git' ? DeployOnPush.setting(machine, app).branch : null,
            commit: source === 'image' ? null : (spec.commit ?? null),
            liveCommit: (await AppReleases.live(machine))[app] ?? null,
            domains: (Array.isArray(domains) ? domains : isRecord(domains) ? Object.values(domains) : []).filter((d) => typeof d === 'string'),
            // The port the daemon used when none was set (an image's or Dockerfile's EXPOSE).
            detectedPort: await detectedPort(machine, app),
            canDeployBuild: isNew,
            canScale: DaemonJobQueue.canScale(machine),
            // Copies of another machine's app: that app's page scales them.
            copyOf: await AppNodes.copyOf(machine, app),
            update: isNew
                ? null
                : `Update the ServerOS daemon on ${machine.name} to v${String(config('daemon.deploy_build_since') ?? '')} or later for Railpack, images, volumes, release commands and the rest of the build settings.`,
            build: settings.toArray(await AppSettings.managedNames(machine, app)),
            deploying: busy === null ? null : await AppDeploys.row(busy),
            lastFailure: await AppDeploys.lastFailure(machine, app),
            proxyNote: await proxyNote(machine, app),
            hook: source === 'upload' ? null : await DeployHooks.props(machine, app),
            schedules: await AppSchedules.props(machine, app),
            schedulesUnavailable: AppSchedules.unavailable(spec),
            pushToDeploy: push === null ? null : DeployOnPush.setting(machine, app),
            can: {
                deployLatest: source === 'git',
                deployCommit: source === 'git',
                rebuild: isNew && builds,
                redeploy: source !== 'upload' || (upload?.usable() ?? false),
                hook: source !== 'upload',
            },
        };
    },
};

async function lastResult(machine: Machine, app: string): Promise<Bag | null> {
    const result = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).where('state', 'succeeded').latest().value<unknown>('result');
    if (isRecord(result)) return result;
    if (typeof result === 'string') {
        try {
            const decoded = JSON.parse(result);
            return isRecord(decoded) ? decoded : null;
        } catch {
            return null;
        }
    }

    return null;
}

async function detectedPort(machine: Machine, app: string): Promise<number | null> {
    const port = (await lastResult(machine, app))?.container_port ?? null;

    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

/** The latest deploy left the app up and did not change the reverse proxy. */
async function proxyNote(machine: Machine, app: string): Promise<string | null> {
    const note = (await lastResult(machine, app))?.proxy_note ?? null;

    return typeof note === 'string' && note !== '' ? note : null;
}
