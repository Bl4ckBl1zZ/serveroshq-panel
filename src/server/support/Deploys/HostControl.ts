/**
 * App\Support\Deploys\HostControl (app/Support/Deploys/HostControl.php).
 *
 * Some deploys control the machine they run on: a repository's own Compose file can ask for
 * anything (privileged, the Docker socket, the host's disk), and a stack that mounts the
 * Docker socket is root access. Sending one, again or changed, takes the same "Run commands"
 * access as the console does.
 *
 * Whoever acts through a connection (an API key, MCP, Ask AI) or a workflow says here whether
 * it may; the job queue asks before any deploy goes to a machine, so every path to one is
 * checked in the same place. Someone signed in to the dashboard, and the panel's own work, are
 * never refused.
 *
 *   await HostControl.within(context.allows(Scopes.COMMANDS), () => ...);
 *   HostControl.guard(job, service);   // throws RuntimeException with why
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { trim } from '@/server/laravel/php';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { filled, pregMatch, values } from '@/server/support/Deploys/php';

type Bag = Record<string, unknown>;

/**
 * The `within()` stack (static in PHP, one request per process), kept per async context so
 * concurrent requests and jobs never see each other's. On globalThis so every bundle copy shares it.
 */
const shared = globalThis as unknown as Record<symbol, AsyncLocalStorage<readonly boolean[]> | undefined>;
const storage = (shared[Symbol.for('serveros.hostControl.allowed')] ??= new AsyncLocalStorage<readonly boolean[]>());

export class HostControl {
    static readonly phpClass = 'App\\Support\\Deploys\\HostControl';

    static readonly COMPOSE = 'compose';

    static readonly DOCKER = 'docker';

    static async within<T>(allowed: boolean, work: () => T | Promise<T>): Promise<T> {
        return await storage.run([...(storage.getStore() ?? []), allowed], work);
    }

    /** Nothing that's acting now is kept from host control: an inner "yes" never widens an outer "no". */
    static allowed(): boolean {
        return !(storage.getStore() ?? []).includes(false);
    }

    /** Why a deploy job controls its machine, or null when it doesn't. */
    static of(job: Bag): string | null {
        if (HostControl.composeFromRepo(job)) return HostControl.COMPOSE;

        return HostControl.inFiles([...values(job.files ?? []), job.dockerfile ?? null]) ? HostControl.DOCKER : null;
    }

    /** An app that runs the Compose file in its own repository. */
    static composeFromRepo(job: Bag): boolean {
        return filled(job.compose_file ?? null) && filled(job.repo ?? null);
    }

    /** Whether a Compose file or Dockerfile the panel wrote asks for a container runtime's socket or a privileged container. */
    static inFiles(contents: Iterable<unknown>): boolean {
        for (const content of contents) {
            if (typeof content !== 'string') continue;
            if (pregMatch('/(docker|containerd|podman|crio)[\\w.-]*\\.sock/i', content) || pregMatch('/^\\s*privileged:\\s*["\\\']?(true|yes|on)\\b/mi', content)) {
                return true;
            }
        }

        return false;
    }

    /** Whether a mount gives a container the machine's Docker, or the disk its socket lives on. */
    static inMount(source: string): boolean {
        source = source === '/' ? '/' : source.replace(/\/+$/, '');

        return pregMatch('#(docker|containerd|podman|crio)[^/]*\\.sock$#', source)
            || ['/', '/var', '/var/run', '/run', '/var/run/docker', '/run/docker', '/run/containerd'].includes(source);
    }

    /** Why this deploy can't go to its machine as whoever is acting now, or null when it can. */
    static refusal(job: Bag, service: string | null = null): string | null {
        if (HostControl.allowed()) return null;
        const why = HostControl.of(job);
        if (why === null) return null;
        const app = filled(service) ? String(service) : filled(job.service ?? null) ? String(job.service) : 'This app';
        const what = why === HostControl.COMPOSE
            ? `${app} runs its repository’s own Compose file, which can control Docker on the machine (root access)`
            : `${app} can reach Docker on the machine, which is root access`;

        switch (AuditContext.via().via ?? null) {
            case 'assistant':
                return `${what}, and Ask AI never changes that. Tell the person to do it from the dashboard.`;
            case 'workflow':
                return `${what}, so a workflow deploys it only when it was last saved, and this run started, from the dashboard or a connection allowed to run commands. Save the workflow again from the dashboard, then run it from there.`;
            default:
                return `${what}, so changing it needs a connection allowed to run commands. Reconnect and allow “Run commands” (it needs two-factor authentication), or do it from the dashboard.`;
        }
    }

    /** @throws RuntimeException */
    static guard(job: Bag, service: string | null = null): void {
        const reason = HostControl.refusal(job, service);
        if (reason !== null) throw new RuntimeException(reason);
    }

    /** The same repository, however its address is written. */
    static sameRepo(a: unknown, b: unknown): boolean {
        const bare = (repo: unknown): string => trim(typeof repo === 'string' ? repo : '').replace(/(\.git)?\/*$/, '').toLowerCase();

        return bare(a) !== '' && bare(a) === bare(b);
    }
}
