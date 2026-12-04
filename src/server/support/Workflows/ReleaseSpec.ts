/**
 * App\Support\Workflows\ReleaseSpec (app/Support/Workflows/ReleaseSpec.php): the rules of a
 * workflow's release step (repo, branch, build steps, services to reload, atomic releases)
 * and the daemon `release` job they become.
 */
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { mbSubstr, phpTruthy, toInt, toStr } from '@/server/support/Ai/php';

export interface ReleaseStep {
    run: string;
    again: boolean;
}

type Rules = Record<string, unknown>;

export class ReleaseSpec {
    static readonly DEFAULT_USER = 'www-data';
    static readonly MAX_STEPS = 12;
    static readonly MODES = ['in_place', 'atomic'];
    static readonly LARAVEL_SHARED = ['.env', 'storage'];
    static readonly LARAVEL_TRIM = ['node_modules'];
    static readonly MAX_KEEP = 10;
    static readonly LARAVEL_STEPS: ReleaseStep[] = [
        { run: 'composer install --no-dev --no-interaction --prefer-dist --optimize-autoloader', again: true },
        { run: 'php artisan storage:link', again: true },
        { run: 'npm ci && npm run build', again: true },
        { run: 'php artisan migrate --force', again: false },
        { run: 'php artisan optimize', again: true },
        { run: 'php artisan queue:restart', again: true },
    ];

    /** The build steps a release runs, from their JSON; null when they aren't a list of at most MAX_STEPS. */
    static steps(json: unknown): ReleaseStep[] | null {
        let decoded: unknown = [];
        if (typeof json === 'string' && json !== '') {
            try {
                decoded = JSON.parse(json);
            } catch {
                return null;
            }
        }
        if (decoded === null || typeof decoded !== 'object') return null;
        const list = Object.values(decoded as object);
        if (list.length > ReleaseSpec.MAX_STEPS) return null;
        const steps: ReleaseStep[] = [];
        for (const step of list) {
            const run = step !== null && typeof step === 'object' ? toStr((step as Rules).run ?? '').trim() : '';
            if (run === '') continue;
            steps.push({ run: mbSubstr(run, 0, 500), again: phpTruthy((step as Rules).again ?? true) });
        }

        return steps;
    }

    /** owner and name of a GitHub repository given as a URL, an SSH address or owner/name; null otherwise. */
    static github(repo: string): [string, string] | null {
        const m = /^(?:https:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(repo.trim());

        return m === null ? null : [m[1], m[2]];
    }

    static list(value: unknown): string[] {
        return toStr(value)
            .split(/[\n,]+/)
            .map((v) => v.trim())
            .filter((v) => v !== '');
    }

    static validInside(path: string): boolean {
        const parts = path.split('/');

        return /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) && !parts.includes('..') && !parts.includes('.') && parts[0] !== '.git';
    }

    static atomic(rules: Rules): boolean {
        return (rules.mode ?? 'in_place') === 'atomic';
    }

    static validUser(user: string): boolean {
        return /^[a-z_][a-z0-9_-]{0,31}$/.test(user) && user !== 'root';
    }

    static validPath(path: string): boolean {
        return path.startsWith('/') && path !== '/' && !path.includes('..') && Buffer.byteLength(path) <= 255;
    }

    static validBranch(branch: string): boolean {
        return /^[A-Za-z0-9._/-]{1,200}$/.test(branch) && !branch.includes('..');
    }

    /** The commit to release: the one pushed when the trigger was a push to this branch, else the branch's head on GitHub. */
    static async commit(workspace: Workspace, rules: Rules, trigger: Rules): Promise<string> {
        const repo = ReleaseSpec.github(toStr(rules.repo ?? ''));
        if (repo === null) throw new RuntimeException('The repository should be owner/name on GitHub.');
        const [owner, name] = repo;
        const branch = toStr(rules.branch ?? '') || 'main';

        const pushed = toStr(trigger.commit ?? trigger.after ?? trigger.sha ?? '');
        const sameRepo = trigger.repo === undefined || trigger.repo === null || toStr(trigger.repo).toLowerCase() === `${owner}/${name}`.toLowerCase();
        const sameBranch = trigger.branch === undefined || trigger.branch === null || trigger.branch === branch;
        if (/^[0-9a-f]{40}$/.test(pushed) && sameRepo && sameBranch) {
            return pushed;
        }

        const head = await GitHubApp.make().headCommit(workspace, owner, name, branch);
        if (head === null) {
            throw new RuntimeException(`Couldn’t find the latest commit on ${branch} of ${owner}/${name}. Check the branch exists and ServerOS’s GitHub App can read the repository.`);
        }

        return head;
    }

    static async job(workspace: Workspace, rules: Rules, commit: string): Promise<Record<string, unknown>> {
        const repo = ReleaseSpec.github(toStr(rules.repo ?? ''));
        if (repo === null) throw new RuntimeException('The repository should be owner/name on GitHub.');
        const [owner, name] = repo;
        const token = await GitHubApp.make().tokenFor(workspace, owner, name);

        const steps = (ReleaseSpec.steps(rules.steps ?? null) ?? []).map((step, i) => ({
            name: ReleaseSpec.stepName(step.run, i),
            run: step.run,
            on_rollback: step.again,
            timeout_secs: 900,
        }));

        const reload = [
            ...ReleaseSpec.list(rules.reload ?? '').map((key) => ({ service: key, action: 'reload' })),
            ...ReleaseSpec.list(rules.restart ?? '').map((key) => ({ service: key, action: 'restart' })),
        ];
        const atomic = ReleaseSpec.atomic(rules);

        const job: Record<string, unknown> = {
            type: 'release',
            service: toStr(rules.service),
            path: toStr(rules.path).replace(/\/+$/, ''),
            user: toStr(rules.user ?? '') || ReleaseSpec.DEFAULT_USER,
            repo: `https://github.com/${owner}/${name}.git`,
            commit,
            steps,
            reload,
            health_url: phpTruthy(rules.health_url ?? '') ? rules.health_url : null,
            discard_changes: phpTruthy(rules.discard_changes ?? false),
            repo_token: token,
            mode: atomic ? 'atomic' : 'in_place',
            shared: atomic ? ReleaseSpec.list(rules.shared ?? ReleaseSpec.LARAVEL_SHARED.join('\n')) : null,
            trim: atomic ? ReleaseSpec.list(rules.trim ?? '') : null,
            keep: atomic ? Math.max(1, Math.min(ReleaseSpec.MAX_KEEP, toInt(rules.keep ?? 3))) : null,
        };

        return Object.fromEntries(Object.entries(job).filter(([, v]) => v !== null));
    }

    private static stepName(run: string, i: number): string {
        const words = run.replace(/^(php artisan|npm run|npm|composer|yarn|pnpm)\s+/, '').split(/\s+/);
        const name = (words[0] ?? '').replace(/[^A-Za-z0-9:_-]/g, '').toLowerCase();

        return name === '' ? 'step ' + (i + 1) : mbSubstr(name, 0, 40);
    }
}
