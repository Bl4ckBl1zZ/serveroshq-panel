/**
 * App\Support\Deploys\DeployOnPush (app/Support/Deploys/DeployOnPush.php): apps set to deploy
 * each push to a branch. A push to that branch of the app's GitHub repository (or GitLab
 * project) deploys the pushed commit, with everything else as the app's last deploy had it.
 *
 * With "only the newest push" on (the default), a push that arrives while the app is deploying
 * waits in the panel instead of building beside it, and a newer push replaces it there, so only
 * the newest commit is built. Only waiting push deploys are ever dropped: never one a person, an
 * AI app, the API or a workflow started, and never a rollback.
 */
import { Cache, LockTimeoutException } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app as container } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { Gate } from '@/server/auth/gate';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { GitLabRepositories } from '@/server/support/Integrations/GitLab/GitLabRepositories';
import { AppDeploys } from './AppDeploys';

type Bag = Record<string, unknown>;

async function jobQueue() {
    const { DaemonJobQueue } = await import('@/server/support/DaemonJobQueue');

    return DaemonJobQueue.make();
}

const specCommit = (job: DaemonJob): string => String((((job.command as Bag | null)?.job ?? {}) as Bag).commit ?? '');

/** Lock the app's push handling; LockTimeoutException when another push holds it. */
function locked<T>(machine: Machine, app: string, callback: () => Promise<T>): Promise<T> {
    return Cache.lock(`deploy-on-push:${machine.id}:${app}`, 30).block(10, callback);
}

/** PHP's (bool) cast for a stored setting. */
function phpBool(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') return Object.keys(value).length > 0;
    return !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');
}

export const DeployOnPush = {
    BRANCH_PATTERN: /^(?!\/|.*\/$|.*\.\.|.*\/\/)[A-Za-z0-9._/-]{1,200}$/,

    /** BRANCH_PATTERN as PHP writes it, for `regex:` rules. */
    BRANCH_PATTERN_PHP: '/^(?!\\/|.*\\/$|.*\\.\\.|.*\\/\\/)[A-Za-z0-9._\\/-]{1,200}$/',

    TRIGGER: 'push',

    REPLACED: 'A newer push replaced this deploy.',

    /** Runs `callback` holding the lock push deploys of the app are held and released under (LockTimeoutException). */
    lock<T>(machine: Machine, app: string, callback: () => Promise<T>): Promise<T> {
        return locked(machine, app, callback);
    },

    /** self::TRIGGER and DeployHooks::TRIGGERS. */
    PUSH_TRIGGERS: ['push', 'hook', 'hook:github', 'hook:gitlab', 'hook:gitea', 'hook:bitbucket'] as readonly string[],

    /** "owner/name" of a GitHub repository address, lowercased; null for anything else. */
    repoName(url: string | null): string | null {
        if (typeof url !== 'string') return null;
        // PCRE's `$` also matches before a final newline.
        const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?\n?$/.exec(url);
        if (m === null) return null;

        return `${m[1]}/${m[2]}`.toLowerCase();
    },

    /** Whether pushes deploy the app, from which branch, and whether only the newest push runs. */
    setting(machine: Machine, app: string): { on: boolean; branch: string; onlyNewest: boolean } {
        const settings = (machine.app_settings?.[app] ?? {}) as Record<string, unknown>;

        return {
            on: phpBool(settings.deploy_on_push ?? false),
            branch: AppDeploys.branch(machine, app) ?? 'main',
            onlyNewest: phpBool(settings.push_only_newest ?? true),
        };
    },

    /**
     * Sends the newest push deploy waiting behind the app's last deploy (older ones are
     * replaced by it), once nothing deploys the app. Null when nothing was sent.
     */
    async release(machine: Machine, app: string): Promise<DaemonJob | null> {
        try {
            return await Cache.lock(`deploy-on-push:${machine.id}:${app}`, 30).block(10, async (): Promise<DaemonJob | null> => {
                if ((await AppDeploys.busy(machine, app)) !== null) return null;
                const waiting = await DaemonJob.query()
                    .where('machine_id', machine.id)
                    .where('service', app)
                    .where('kind', 'deploy')
                    .where('state', 'queued')
                    .where('held', true)
                    .whereIn('trigger', [...DeployOnPush.PUSH_TRIGGERS])
                    .orderByDesc('created_at')
                    .get();
                const newest = waiting.shift() ?? null;
                const commit = String(((newest?.command as Record<string, unknown> | null)?.job as Record<string, unknown> | undefined)?.commit ?? '');
                for (const older of waiting) {
                    await DeployOnPush.replace(older, commit);
                }
                if (newest !== null) {
                    const { DaemonJobQueue } = await import('@/server/support/DaemonJobQueue');
                    await container.make<InstanceType<typeof DaemonJobQueue>>('App\\Support\\DaemonJobQueue', () => new DaemonJobQueue()).release(newest);
                }

                return newest;
            });
        } catch (e) {
            if (e instanceof LockTimeoutException) return null;
            throw e;
        }
    },

    /** A push deploy that never ran: a newer one took its place. */
    async replace(older: DaemonJob, newer: string, branch: string | null = null): Promise<void> {
        await older.forceFill({ state: 'cancelled', held: false, phase: null, error: { phase: 'panel', message: DeployOnPush.REPLACED }, finished_at: now() }).save();
        const machine = await older.related<Machine>('machine');
        const commit = String(((older.command as Record<string, unknown> | null)?.job as Record<string, unknown> | undefined)?.commit ?? '');
        const meta = Object.fromEntries(Object.entries({ commit: commit.slice(0, 7), newer: newer.slice(0, 7), branch }).filter(([, v]) => v !== null && v !== '' && v !== '0'));
        await Activity.system(machine.workspace_id, 'app.push_replaced', String(older.service ?? ''), machine, meta);
    },
    /**
     * Why pushes to this repository can't deploy an app: only a GitHub repository the
     * workspace's GitHub connection can see sends them. Null when they can.
     */
    async cannotWatch(workspace: Workspace, repo: unknown): Promise<string | null> {
        const name = DeployOnPush.repoName(typeof repo === 'string' ? repo : null);
        if (name === null) {
            return 'Deploying each push works for apps deployed from GitHub, or from GitLab with its account connected in Integrations. For other hosts, use the app’s deploy hook.';
        }
        if (!(await GitHubApp.enabled())) {
            return 'Deploying each push needs GitHub connected to this panel. Use the app’s deploy hook instead, or ask whoever runs the panel to set up the GitHub app.';
        }
        const [owner, repository] = name.split('/', 2);
        if ((await GitHubApp.make().tokenFor(workspace, owner, repository)) === null) {
            return (await GitHubApp.connected(workspace, owner))
                ? `The ServerOS app on GitHub can’t see ${name}. Add it to the app’s repositories on GitHub, then turn this on.`
                : `Connect GitHub in Settings › General and give the ServerOS app ${name}, then turn this on. Pushes reach ServerOS through it.`;
        }

        return null;
    },

    /** Whether pushes can deploy an app from this address: a GitHub repository, or a project of a GitLab account the workspace connected. */
    async supports(workspace: Workspace, url: string | null): Promise<boolean> {
        return DeployOnPush.repoName(url) !== null || (await gitlabRepositories().find(workspace, url)) !== null;
    },

    /**
     * $workspaces are those the push's GitHub installation (or GitLab account) covers;
     * $sameRepo says whether an app's repository address is the pushed one (a GitHub
     * "owner/name" when null).
     */
    async handle(workspaces: number[], repo: string, branch: string, commit: string, sameRepo: ((url: string | null) => boolean) | null = null): Promise<{ started: number; skipped: number }> {
        let started = 0;
        let skipped = 0;
        repo = repo.toLowerCase();
        const same = sameRepo ?? ((url: string | null): boolean => DeployOnPush.repoName(url) === repo);

        const { Machine: MachineModel } = await import('@/server/models/Machine');
        const machines = workspaces.length === 0 ? [] : await MachineModel.query().whereIn('workspace_id', workspaces).whereNotNull('app_settings').with('workspace').get();
        for (const machine of machines) {
            for (const app of Object.keys(machine.app_settings ?? {})) {
                const setting = DeployOnPush.setting(machine, app);
                if (!setting.on || setting.branch !== branch) continue;
                const spec = await AppDeploys.spec(machine, app);
                const address = spec?.repo ?? null;
                if (spec === null || !same(typeof address === 'string' ? address : null)) continue;

                const outcome = await DeployOnPush.deployCommit(machine, app, commit, branch, DeployOnPush.TRIGGER);
                if (outcome.started) started++;
                else skipped++;
            }
        }

        return { started, skipped };
    },

    /**
     * Deploys a pushed commit of an app, with everything else as its latest deploy had it: from
     * GitHub's push to its branch, or its deploy hook. With "only the newest push" on, it waits
     * while the app deploys, and replaces an older push that's waiting. Why it didn't is
     * recorded. $again deploys it even when that commit is live (an image, pulled again). The
     * reason is null for a commit already deploying.
     */
    async deployCommit(
        machine: Machine,
        app: string,
        commit: string,
        branch: string,
        trigger: string,
        user: User | null = null,
        meta: Bag = {},
        again = false,
    ): Promise<{ started: boolean; reason: string | null; job: DaemonJob | null }> {
        let spec = await AppDeploys.spec(machine, app);
        if (spec === null) return { started: false, reason: 'it has no deploy to copy settings from', job: null };
        if (await DeployOnPush.alreadyDeploying(machine, app, commit, again)) return { started: false, reason: null, job: null };

        const setting = DeployOnPush.setting(machine, app);
        user ??= await actor(machine, app);
        const queue = await jobQueue();
        let reason: string | null = user === null ? 'no one in the workspace can deploy it' : await queue.unavailable(machine, 'deploy');
        let job: DaemonJob | null = null;
        if (reason === null && user !== null) {
            spec = { ...spec, commit: commit.toLowerCase() };
            const deploySpec = spec;
            const deployer = user;
            let duplicate = false;
            try {
                [reason, job] = await locked(machine, app, async (): Promise<[string | null, DaemonJob | null]> => {
                    // Again under the lock: a delivery for the same commit may have queued it meanwhile.
                    if (await DeployOnPush.alreadyDeploying(machine, app, commit, again)) {
                        duplicate = true;
                        return [null, null];
                    }
                    let hold = false;
                    if (setting.onlyNewest) {
                        await replaceWaiting(machine, app, commit, branch);
                        hold = (await AppDeploys.busy(machine, app)) !== null;
                    }
                    try {
                        return [null, await queue.deploy(machine, deployer, deploySpec, { hold, trigger, meta })];
                    } catch (e) {
                        if (!(e instanceof RuntimeException)) throw e;
                        return [e.message, null];
                    }
                });
            } catch (e) {
                if (!(e instanceof LockTimeoutException)) throw e;
                reason = 'another push to it was being handled at the same moment';
            }
            if (duplicate) return { started: false, reason: null, job: null };
            if (reason === null) return { started: true, reason: null, job };
        }

        await Activity.system(machine.workspace_id, 'app.push_skipped', app, machine, { reason, branch, commit: commit.slice(0, 7), trigger });

        return { started: false, reason, job: null };
    },

    /**
     * Queues a deploy a push started. With only the newest push building, it waits while the
     * app is deploying and replaces an older push waiting there. Returns why it couldn't be
     * queued, or null.
     */
    async queuePush(machine: Machine, app: string, user: User, job: Bag, branch: string | null = null, onlyNewest = true): Promise<string | null> {
        const commit = String(job.commit ?? '');
        const queue = await jobQueue();

        try {
            return await locked(machine, app, async (): Promise<string | null> => {
                // A delivery for the same commit may have queued it since the caller checked.
                if (commit !== '' && (await DeployOnPush.alreadyDeploying(machine, app, commit))) return null;
                let hold = false;
                if (onlyNewest) {
                    await replaceWaiting(machine, app, commit, branch);
                    hold = (await AppDeploys.busy(machine, app)) !== null;
                }
                try {
                    await queue.deploy(machine, user, job, { hold, trigger: DeployOnPush.TRIGGER });
                } catch (e) {
                    if (!(e instanceof RuntimeException)) throw e;
                    return e.message;
                }

                return null;
            });
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            return 'another push to it was being handled at the same moment';
        }
    },

    /** GitHub sends a push again when a delivery is retried; the commit queued, running or live already is never deployed twice. */
    async alreadyDeploying(machine: Machine, app: string, commit: string, again = false): Promise<boolean> {
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('service', app)
            .whereIn('state', again ? ['queued', 'running'] : ['queued', 'running', 'succeeded'])
            .where('created_at', '>=', now().subDay())
            .get();

        return jobs.some((job) => specCommit(job).toLowerCase() === commit.toLowerCase());
    },

    /** The person with this id while they can still manage the workspace's machines; the workspace's owner otherwise. */
    async actorFor(machine: Machine, id: number | null): Promise<User | null> {
        const workspace = await machine.related<Workspace>('workspace');
        const user = id !== null ? await User.query().find(id) : null;
        if (user !== null && (await workspace.members().whereKey(user.id).exists()) && (await Gate.forUser(user).allows('manageMachines', workspace))) return user;

        return (await workspace.related<User | null>('owner')) ?? null;
    },
};

/** The person who turned the switch on, while they can still manage the workspace's machines; the workspace's owner otherwise. */
async function actor(machine: Machine, app: string): Promise<User | null> {
    const id = ((machine.app_settings?.[app] ?? {}) as Bag).push_user_id ?? null;

    return DeployOnPush.actorFor(machine, typeof id === 'number' && Number.isInteger(id) ? id : null);
}

async function waiting(machine: Machine, app: string): Promise<DaemonJob[]> {
    return DaemonJob.query()
        .where('machine_id', machine.id)
        .where('service', app)
        .where('kind', 'deploy')
        .where('state', 'queued')
        .where('held', true)
        .whereIn('trigger', [...DeployOnPush.PUSH_TRIGGERS])
        .orderByDesc('created_at')
        .get();
}

async function replaceWaiting(machine: Machine, app: string, commit: string, branch: string | null): Promise<void> {
    for (const older of await waiting(machine, app)) await DeployOnPush.replace(older, commit, branch);
}

function gitlabRepositories(): GitLabRepositories {
    return container.make<GitLabRepositories>('App\\Support\\Integrations\\GitLab\\GitLabRepositories', () => new GitLabRepositories());
}
