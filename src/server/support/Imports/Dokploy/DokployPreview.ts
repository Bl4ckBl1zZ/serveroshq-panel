/**
 * App\Support\Imports\Dokploy\DokployPreview (app/Support/Imports/Dokploy/DokployPreview.php):
 * what an import would do with each Dokploy service: the ServerOS app it becomes, and whether
 * it's ready to move, needs something first (a git connection, a server joined, a domain
 * freed), or can't move yet. It reads the snapshot and the workspace and changes nothing.
 *
 * PHP builds its state in the constructor; the queries are async here, so build() reads it.
 */
import { __, type Replace } from '@/server/laravel/translator';
import type { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { GitLabRepositories } from '@/server/support/Integrations/GitLab/GitLabRepositories';
import { Placement } from '@/server/support/Projects/Placement';
import type { Snapshot, SnapshotService } from './DokploySnapshot';

export interface PreviewNote {
    tone: string;
    text: string;
}

export interface PreviewRow {
    key: string;
    project: string;
    environment: string;
    name: string;
    kind: string;
    type: string;
    from: string | null;
    target: string;
    state: string;
    notes: PreviewNote[];
    domains: string[];
    server: string | null;
}

export interface Preview {
    rows: PreviewRow[];
    counts: { ready: number; input: number; skip: number };
    projects: number;
    domains: number;
    databases: number;
    warnings: string[];
}

const DATABASES: Record<string, string> = { postgres: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', mongo: 'MongoDB', redis: 'Redis', libsql: 'LibSQL' };

const BUILDERS: Record<string, string> = { nixpacks: 'Nixpacks', heroku_buildpacks: 'Heroku buildpacks', paketo_buildpacks: 'Paketo buildpacks', static: 'a static build' };

const has = (record: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

/** PHP's strtok($s, '/'): the first piece that isn't empty, or false. */
const firstPiece = (value: string): string | false => value.split('/').find((piece) => piece !== '') ?? false;

export class DokployPreview {
    static readonly READY = 'ready';
    static readonly INPUT = 'input';
    static readonly SKIP = 'skip';

    private names: string[] = [];

    /** domain => the app on the machine that serves it */
    private domains: Record<string, string> = {};

    /** domain => the app in this import that takes it first */
    private claimed: Record<string, string> = {};

    /** GitHub account => whether it's limited to chosen repositories */
    private githubAccounts: Record<string, boolean> = {};

    private gitlab = false;

    /** Dokploy server id => the workspace machine at its address */
    private joined: Record<string, Machine> = {};

    private serverNames: Record<string, string> = {};

    constructor(
        private readonly snapshot: Snapshot | Record<string, unknown>,
        private readonly workspace: Workspace,
        private readonly machine: Machine | null,
    ) {}

    private async boot(): Promise<void> {
        const machine = this.machine;
        this.names = machine === null ? [] : (await Placement.taken(machine)).services;
        this.domains = {};
        if (machine !== null) {
            for (const { domain, app } of await Placement.domains(machine)) this.domains[domain] = app;
        }
        for (const installation of (await this.workspace.githubInstallations().get()) as GitHubInstallation[]) {
            const login = installation.account_login.toLowerCase();
            // One unlimited installation for the account is enough.
            this.githubAccounts[login] = (this.githubAccounts[login] ?? true) && installation.repository_ids !== null;
        }
        this.gitlab = await this.workspace.integrations().where('provider', GitLabRepositories.PROVIDER).exists();
        const machines = (await this.workspace.machines().select('id', 'name', 'ip_address').get()) as Machine[];
        for (const server of (this.snapshot as Snapshot).servers) {
            this.serverNames[server.id] = server.name;
            const match = server.ip === null ? undefined : machines.find((m) => m.ip_address === server.ip);
            if (match !== undefined) this.joined[server.id] = match;
        }
    }

    async build(): Promise<Preview> {
        await this.boot();
        const snapshot = this.snapshot as Snapshot;
        const rows: PreviewRow[] = [];
        for (const project of snapshot.projects) {
            for (const environment of project.environments) {
                for (const service of environment.services) {
                    rows.push(this.row(project.name, environment.name, service));
                }
            }
        }
        const count = (state: string) => rows.filter((row) => row.state === state).length;

        return {
            rows,
            counts: { ready: count(DokployPreview.READY), input: count(DokployPreview.INPUT), skip: count(DokployPreview.SKIP) },
            projects: snapshot.projects.length,
            domains: rows.reduce((sum, row) => sum + row.domains.length, 0),
            databases: rows.filter((row) => has(DATABASES, row.kind)).length,
            warnings: snapshot.warnings,
        };
    }

    private row(project: string, environment: string, service: SnapshotService): PreviewRow {
        const kind = service.kind;
        const blocked: string[] = [];
        const needs: string[] = [];
        const notes: PreviewNote[] = [];

        if (service.server !== null && !has(this.joined, service.server)) {
            needs.push(t('Runs on the Dokploy server :name. Join it to ServerOS first.', { name: this.serverNames[service.server] ?? service.server }));
        }

        if (kind === 'application' || kind === 'compose') {
            const repo = service.repo ?? '';
            let git: [string, string] | null;
            switch (service.source) {
                case 'github':
                    git = this.hasGitHub(service.repo)
                        ? null
                        : [DokployPreview.INPUT, t('Connect GitHub for :owner so ServerOS can build it.', { owner: firstPiece(repo) || 'this repository' })];
                    break;
                case 'gitlab':
                    git = this.gitlab ? null : [DokployPreview.INPUT, t('Connect GitLab so ServerOS can build it.')];
                    break;
                case 'gitea':
                    git = [DokployPreview.SKIP, t('Apps from Gitea can’t be imported yet.')];
                    break;
                case 'bitbucket':
                    git = [DokployPreview.SKIP, t('Apps from Bitbucket can’t be imported yet.')];
                    break;
                case 'git':
                    // Over https it may well be public; over SSH it needs a key.
                    git = repo.startsWith('http')
                        ? ['warn', t('If :repo is private, add a ServerOS deploy key to it.', { repo: DokployPreview.bare(service.repo) ?? '' })]
                        : [DokployPreview.INPUT, t('Add a ServerOS deploy key to :repo.', { repo: DokployPreview.bare(service.repo) ?? 'its repository' })];
                    break;
                case 'drop':
                    git = [DokployPreview.INPUT, t('It was deployed from an uploaded file. Upload its code again.')];
                    break;
                default:
                    git = null;
            }
            const owner = repo.split('/')[0];
            if (service.source === 'github' && git === null && (this.githubAccounts[owner.toLowerCase()] ?? false) === true) {
                notes.push({ tone: 'warn', text: t('ServerOS’s GitHub app sees only chosen repositories of :owner. Check :repo is one of them.', { owner, repo }) });
            }
            if (git !== null && git[0] === DokployPreview.SKIP) blocked.push(git[1]);
            else if (git !== null && git[0] === DokployPreview.INPUT) needs.push(git[1]);
            else if (git !== null) notes.push({ tone: 'warn', text: git[1] });
            if (service.registry) needs.push(t('Sign in to its image registry again in ServerOS.'));
        }
        if (kind === 'application' && service.build !== null && has(BUILDERS, service.build)) {
            notes.push({ tone: 'warn', text: t('Builds with Railpack instead of :builder.', { builder: BUILDERS[service.build] }) });
        }
        if (kind === 'compose' && service.composeType === 'stack') {
            notes.push({ tone: 'warn', text: t('A Swarm stack: it runs as Compose, without its deploy: settings.') });
        }
        if (kind === 'libsql') {
            notes.push({ tone: 'warn', text: t('Runs from its image, since ServerOS has no LibSQL template.') });
        }
        if (service.replicas > 1) {
            notes.push({ tone: 'warn', text: t('Runs as one container instead of :count replicas.', { count: String(service.replicas) }) });
        }
        for (const mount of service.mounts) {
            if (mount.type === 'bind') {
                notes.push({ tone: 'info', text: t('Keeps its bind mount of :from at :to.', { from: mount.hostPath ?? '', to: mount.mountPath }) });
            } else if (mount.type === 'file') {
                notes.push({ tone: 'info', text: t('Keeps its file at :path.', { path: mount.mountPath }) });
            }
        }
        const published = service.ports.map((p) => p.published);
        if (service.externalPort !== null) published.push(service.externalPort);
        if (published.length > 0) {
            notes.push({ tone: 'warn', text: t('Its open port :ports isn’t opened on ServerOS. Apps in the project still reach it.', { ports: published.join(', ') }) });
        }
        if (service.redirects > 0 || service.security > 0) {
            notes.push({ tone: 'warn', text: t('Set up its redirects and basic auth again after it moves.') });
        }
        if (service.previews) {
            notes.push({ tone: 'info', text: t('Preview deployments become this project’s previews.') });
        }

        const hosts = [...new Set(service.domains.map((d) => d.host))];
        for (const host of hosts) {
            if (has(this.domains, host)) {
                needs.push(t(':domain is already served by :app on this machine.', { domain: host, app: this.domains[host] }));
            } else if (has(this.claimed, host)) {
                needs.push(t(':domain is also used by :app in this import. A domain goes to one app on a machine.', { domain: host, app: this.claimed[host] }));
            }
        }

        const target = this.target(service.name, service.appName);
        if (blocked.length === 0) {
            for (const host of hosts) {
                if (!has(this.claimed, host)) this.claimed[host] = target;
            }
        }
        if (target !== DokployPreview.slug(service.name, service.appName)) {
            notes.push({ tone: 'info', text: t('Named :name, since that name is taken.', { name: target }) });
        }

        const state = blocked.length > 0 ? DokployPreview.SKIP : needs.length > 0 ? DokployPreview.INPUT : DokployPreview.READY;

        return {
            key: `${kind}:${service.id}`,
            project,
            environment,
            name: service.name,
            kind,
            type: DATABASES[kind] ?? (kind === 'compose' ? 'Compose' : 'App'),
            from: this.from(service),
            target,
            state,
            notes: [...blocked.map((text) => ({ tone: 'bad', text })), ...needs.map((text) => ({ tone: 'input', text })), ...notes],
            domains: hosts,
            server: service.server === null ? null : (this.joined[service.server]?.name ?? this.serverNames[service.server] ?? null),
        };
    }

    /** Where a service comes from, in a few words: a repository and branch, or an image. */
    private from(service: SnapshotService): string | null {
        const repo = DokployPreview.bare(service.repo);
        if (repo !== null) return service.branch === null ? repo : `${repo} @ ${service.branch}`;
        if (service.image !== null) return service.image;
        if (service.source === 'raw') return t('Compose file in Dokploy');
        if (service.source === 'drop') return t('Uploaded code');

        return null;
    }

    /**
     * A repository address without the credentials a git URL can carry: a user and token
     * (https://user:token@host/repo.git), or a query or fragment (?token=...).
     */
    static bare(repo: string | null): string | null {
        return repo === null ? null : repo.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1').replace(/[?#][\s\S]*$/, '');
    }

    private hasGitHub(repo: string | null): boolean {
        const owner = String(firstPiece(repo ?? '') || '').toLowerCase();

        return owner !== '' && has(this.githubAccounts, owner);
    }

    /**
     * The app name it takes on ServerOS: its Dokploy name, made one ServerOS accepts, with a
     * number on the end when the machine or this import already has it.
     */
    private target(name: string, appName: string): string {
        const base = DokployPreview.slug(name, appName);
        let target = base;
        for (let n = 2; this.names.includes(target); n++) {
            const suffix = `-${n}`;
            target = base.slice(0, 63 - suffix.length) + suffix;
        }
        this.names.push(target);

        return target;
    }

    static slug(name: string, fallback: string): string {
        for (const candidate of [name, fallback]) {
            let slug = candidate
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '');
            if (slug !== '') {
                if (!/^[a-z]/.test(slug)) slug = `app-${slug}`;

                return slug.slice(0, 63).replace(/-+$/, '');
            }
        }

        return 'app';
    }
}

function t(text: string, replace: Replace = {}): string {
    return __(text, replace);
}
