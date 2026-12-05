/**
 * App\Support\Deploys\DeployHooks (app/Support/Deploys/DeployHooks.php): an app's secret deploy
 * address. A POST to it deploys the app: a plain one (optionally naming a commit or branch), or
 * a push from GitHub, GitLab, Gitea, Forgejo or Bitbucket, where only the app's own branch
 * deploys. Pushes get the same waiting and only-the-newest rules as GitHub pushes do.
 */
import { createHash } from 'node:crypto';
import { Gate } from '@/server/auth/gate';
import type { Request } from '@/server/http/Request';
import { route } from '@/server/http/router';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { AppDeployHook } from '@/server/models/AppDeployHook';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AppCommits } from './AppCommits';
import { AppDeploys } from './AppDeploys';
import { DeployOnPush } from './DeployOnPush';
import { DeployRequest } from './DeployRequest';
import { isRecord, isRuntimeException, pregMatch, truthy } from './php';

type Bag = Record<string, unknown>;

const ZERO = '0000000000000000000000000000000000000000';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export interface HookRequest {
    provider: string;
    pushes: Record<string, string> | null;
    commit: string | null;
    branch: string | null;
    ignore: string | null;
}

export class DeployHooks {
    static readonly TOKEN_PATTERN = 'dh_[A-Za-z0-9]{40}';
    static readonly GENERIC = 'hook';
    static readonly PROVIDERS = ['github', 'gitlab', 'gitea', 'bitbucket'];
    static readonly TRIGGERS = [DeployHooks.GENERIC, 'hook:github', 'hook:gitlab', 'hook:gitea', 'hook:bitbucket'];
    static readonly PER_MINUTE = 10;

    constructor(private readonly commits: AppCommits = AppCommits.make()) {}

    static make(): DeployHooks {
        return new DeployHooks(AppCommits.make());
    }

    /** A new address; any older one stops working. */
    static async issue(machine: Machine, app: string, user: User): Promise<{ hook: AppDeployHook; url: string }> {
        const token = 'dh_' + Str.random(40);
        const hook = await AppDeployHook.query().updateOrCreate(
            { machine_id: machine.id, service: app },
            { token_hash: sha256(token), hint: token.slice(-4), user_id: user.id, last_used_at: null, last_trigger: null },
        );

        return { hook, url: DeployHooks.url(token) };
    }

    static url(token: string): string {
        return route('deploy-hooks.receive', { token });
    }

    static find(token: string): Promise<AppDeployHook | null> {
        return AppDeployHook.query().with('machine.workspace').where('token_hash', sha256(token)).first();
    }

    static of(machine: Machine, app: string): Promise<AppDeployHook | null> {
        return AppDeployHook.query().where('machine_id', machine.id).where('service', app).first();
    }

    static async props(machine: Machine, app: string): Promise<Bag> {
        const hook = await DeployHooks.of(machine, app);
        const user = hook === null ? null : await hook.related<User | null>('user');

        return {
            exists: hook !== null,
            hint: hook === null ? null : '…' + hook.hint,
            createdAt: hook?.created_at?.toIso8601String() ?? null,
            lastUsedAt: hook?.last_used_at?.toIso8601String() ?? null,
            lastTrigger: hook?.last_trigger ?? null,
            by: user?.name ?? null,
        };
    }

    /** What a request to the address asks for: which provider sent it, and the branches it pushed with their commits. */
    static read(req: Request): HookRequest {
        const header = (name: string): string => String(req.header(name) ?? '').trim().toLowerCase();
        const data: Bag = req.isJson() ? { ...req.request } : req.all();
        const result: HookRequest = { provider: DeployHooks.GENERIC, pushes: null, commit: null, branch: null, ignore: null };

        // Gitea and Forgejo send GitHub's header too, so they go first.
        const gitea = header('X-Forgejo-Event') || header('X-Gitea-Event') || header('X-Gogs-Event');
        if (gitea !== '' || header('X-GitHub-Event') !== '') {
            result.provider = gitea !== '' ? 'gitea' : 'github';
            const event = gitea !== '' ? gitea : header('X-GitHub-Event');
            if (event !== 'push') return { ...result, ignore: event === 'ping' ? 'ping' : 'not a push' };

            return { ...result, ...refPush(str(data.ref), str(data.after), truthy(data.deleted ?? false)) };
        }

        const gitlab = header('X-Gitlab-Event');
        if (gitlab !== '') {
            result.provider = 'gitlab';
            if ((data.object_kind ?? null) !== 'push') return { ...result, ignore: 'not a push' };

            return { ...result, ...refPush(str(data.ref), str(data.after ?? data.checkout_sha ?? ''), false) };
        }

        const bitbucket = header('X-Event-Key');
        if (bitbucket !== '') {
            result.provider = 'bitbucket';
            if (bitbucket !== 'repo:push') return { ...result, ignore: 'not a push' };
            const pushes: Record<string, string> = {};
            const changes = isRecord(data.push) ? data.push.changes : null;
            for (const change of Array.isArray(changes) ? changes : isRecord(changes) ? Object.values(changes) : []) {
                const next = isRecord(change) && isRecord(change.new) ? change.new : null;
                const hash = next !== null && isRecord(next.target) ? (next.target.hash ?? null) : null;
                if (next !== null && next.type === 'branch' && typeof next.name === 'string' && typeof hash === 'string' && pregMatch(DeployRequest.COMMIT_PATTERN, hash)) {
                    Object.defineProperty(pushes, next.name, { value: hash.toLowerCase(), writable: true, enumerable: true, configurable: true });
                }
            }

            return Object.keys(pushes).length === 0 ? { ...result, ignore: 'no branch was pushed' } : { ...result, pushes };
        }

        const commit = data.commit ?? data.ref ?? null;
        const branch = data.branch ?? null;

        return {
            ...result,
            commit: typeof commit === 'string' && commit.trim() !== '' ? commit.trim() : null,
            branch: typeof branch === 'string' && branch.trim() !== '' ? branch.trim() : null,
        };
    }

    /** Deploys the hook's app for what the request asks. */
    async handle(hook: AppDeployHook, req: Request): Promise<{ status: number; body: Bag }> {
        const machine = await hook.related<Machine>('machine');
        const app = hook.service;
        const asked = DeployHooks.read(req);
        const trigger = asked.provider === DeployHooks.GENERIC ? DeployHooks.GENERIC : 'hook:' + asked.provider;
        const ignored = (why: string): { status: number; body: Bag } => ({ status: 200, body: { ignored: true, reason: why } });

        if (asked.ignore !== null) return ignored(asked.ignore);
        const spec = await AppDeploys.spec(machine, app);
        if (spec === null) return { status: 404, body: { error: `${app} isn’t on ${machine.name} any more.` } };
        if (String(spec.repo ?? '').includes('/api/deploy-sources/')) {
            return { status: 409, body: { error: `${app}’s code was uploaded as a .zip, so there’s nothing for a hook to fetch. Upload a new version on its page.` } };
        }

        const branch = DeployOnPush.setting(machine, app).branch;
        const user = await actor(hook, machine);
        if (user === null) return { status: 409, body: { error: 'No one in the workspace can deploy it any more.' } };

        const image = AppDeploys.isImage(spec);
        let commit: string;
        if (asked.pushes !== null) {
            if (!Object.hasOwn(asked.pushes, branch)) return ignored(`only pushes to ${branch} deploy ${app}`);
            commit = asked.pushes[branch];
        } else if (image) {
            commit = String(spec.commit);
        } else {
            if (asked.branch !== null && asked.commit === null && asked.branch !== branch) return ignored(`only ${branch} deploys ${app}`);
            try {
                commit = (await this.commits.resolve(machine, user, app, spec, asked.commit ?? branch)).commit;
            } catch (e) {
                if (!isRuntimeException(e)) throw e;
                return { status: 422, body: { error: e.message } };
            }
        }

        await hook.forceFill({ last_used_at: now(), last_trigger: trigger }).save();
        const outcome = await DeployOnPush.deployCommit(machine, app, commit, branch, trigger, user, {}, image);
        if (!outcome.started) {
            if (outcome.reason === null) return ignored('that commit is already deploying or live');
            const reason = outcome.reason.replace(/\.+$/, '');

            return { status: 409, body: { error: reason.charAt(0).toUpperCase() + reason.slice(1) + '.' } };
        }
        const job = outcome.job;

        return { status: 202, body: { deployed: true, jobId: job?.id ?? null, app, commit: image ? null : commit, waiting: truthy(job?.held ?? false) } };
    }
}

/** PHP (string) of a decoded value. */
function str(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';

    return typeof value === 'object' ? 'Array' : String(value);
}

function refPush(ref: string, after: string, deleted: boolean): { pushes: Record<string, string> | null; ignore: string | null } {
    if (!ref.startsWith('refs/heads/')) return { pushes: null, ignore: 'not a branch' };
    if (deleted || after === ZERO || !pregMatch(DeployRequest.COMMIT_PATTERN, after)) return { pushes: null, ignore: 'the branch was deleted' };

    return { pushes: { [ref.slice('refs/heads/'.length)]: after.toLowerCase() }, ignore: null };
}

/** Who made the address, while they can still manage the workspace's machines; its owner otherwise. */
async function actor(hook: AppDeployHook, machine: Machine): Promise<User | null> {
    const workspace = await machine.related<Workspace>('workspace');
    const user = await hook.related<User | null>('user');
    if (user !== null && (await workspace.members().whereKey(user.id).exists()) && (await Gate.forUser(user).allows('manageMachines', workspace))) return user;

    return (await workspace.related<User | null>('owner')) ?? null;
}
