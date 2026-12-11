/**
 * App\Support\Projects\Previews (app/Support/Projects/Previews.php): pull request previews. A
 * pull request on the project's repository gets an environment copied from Production on the
 * preview machine, at the pull request's code, with an address of its own and none of
 * Production's secrets; new commits deploy it again, and closing it removes it.
 */
import { randomBytes } from 'node:crypto';
import { app } from '@/server/laravel/container';
import { trim } from '@/server/laravel/php';
import { report } from '@/server/log';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectNode } from '@/server/models/ProjectNode';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { isUniqueViolation } from '@/server/support/Auth/GoogleTeamAccess';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { filled, int, isRecord, truthy } from '@/server/support/Deploys/php';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';
import { Environments } from './Environments';
import { Placement } from './Placement';
import { jobSpec } from './ProjectLinks';

type Spec = Record<string, unknown>;

export interface PreviewSettings {
    enabled: boolean;
    repo: string;
    machine_id: number | null;
    copy_data: boolean;
    domain: string | null;
    limit: number;
    user_id: number | null;
}

function asStrings(value: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (isRecord(value) || Array.isArray(value)) {
        for (const [key, v] of Object.entries(value)) out[key] = v === null || v === undefined || v === false ? '' : v === true ? '1' : String(v);
    }
    return out;
}

export class Previews {
    static readonly KEY = 'App\\Support\\Projects\\Previews';
    static readonly MAX = 10;
    static readonly DEFAULT_LIMIT = 3;

    static make(): Previews {
        return app.make<Previews>(Previews.KEY, () => new Previews());
    }

    private get environments(): Environments {
        return Environments.make();
    }

    private get queue(): DaemonJobQueue {
        return DaemonJobQueue.make();
    }

    static settings(project: Project): PreviewSettings {
        const raw = (project as unknown as { previews?: unknown }).previews;
        const previews = isRecord(raw) ? raw : {};

        return {
            enabled: truthy(previews.enabled ?? false),
            repo: previews.repo === undefined || previews.repo === null ? '' : String(previews.repo),
            machine_id: previews.machine_id !== undefined && previews.machine_id !== null ? int(previews.machine_id) : null,
            copy_data: truthy(previews.copy_data ?? false),
            domain: filled(previews.domain ?? null) ? String(previews.domain) : null,
            limit: Math.max(1, Math.min(Previews.MAX, int(previews.limit ?? Previews.DEFAULT_LIMIT))),
            user_id: previews.user_id !== undefined && previews.user_id !== null ? int(previews.user_id) : null,
        };
    }

    static repoOf(spec: Spec): string | null {
        const parsed = ReleaseSpec.github(spec.repo === undefined || spec.repo === null ? '' : String(spec.repo));

        return parsed === null ? null : `${parsed[0]}/${parsed[1]}`.toLowerCase();
    }

    static async repos(project: Project): Promise<string[]> {
        const repos: string[] = [];
        for (const appNode of (await (await project.production()).nodes().where('kind', 'app').with('machine').get()) as ProjectNode[]) {
            const spec = jobSpec(await Deploys.lastDeploy(await appNode.related<Machine>('machine'), appNode.name)) ?? {};
            const repo = Previews.repoOf(spec);
            if (repo !== null && !repos.includes(repo)) repos.push(repo);
        }

        return repos;
    }

    /**
     * A repository's own Compose file can ask for anything (privileged, the Docker socket, the
     * host's disk). A preview would run the pull request's copy of it, so anyone who can push a
     * branch would control the machine.
     */
    static runsOwnCompose(spec: Spec): boolean {
        return filled(spec.compose_file ?? null) && filled(spec.repo ?? null);
    }

    /** The production app that runs the previewed repository's own Compose file, if one does: such a project gets no previews. */
    static async composeApp(project: Project): Promise<string | null> {
        const repo = Previews.settings(project).repo.toLowerCase();
        for (const appNode of (await (await project.production()).nodes().where('kind', 'app').with('machine').get()) as ProjectNode[]) {
            const spec = jobSpec(await Deploys.lastDeploy(await appNode.related<Machine>('machine'), appNode.name)) ?? {};
            if (Previews.repoOf(spec) === repo && Previews.runsOwnCompose(spec)) {
                return appNode.name;
            }
        }

        return null;
    }

    static composeReason(appName: string): string {
        return `${appName} runs its repository’s own Compose file, which can control Docker on the machine, so pull requests don’t get previews.`;
    }

    async opened(project: Project, number: number, head: string): Promise<ProjectEnvironment | null> {
        const settings = Previews.settings(project);
        const user = await this.actor(project);
        if (!settings.enabled || user === null) return null;
        const workspace = await project.related<Workspace>('workspace');
        const composeApp = await Previews.composeApp(project);
        if (composeApp !== null) {
            await Activity.system(workspace, 'project.preview_skipped', `#${number} in ${project.name}`, null, { reason: Previews.composeReason(composeApp) });

            return null;
        }
        const existing = await this.find(project, number);
        if (existing !== null) {
            await this.updated(project, number, head);

            return existing;
        }

        const open = await project.environments().whereNotNull('pull_request').count();
        const machine = settings.machine_id === null ? null : ((await workspace.machines().find(settings.machine_id)) as Machine | null);
        if (open >= settings.limit || machine === null) {
            await Activity.system(workspace, 'project.preview_skipped', `#${number} in ${project.name}`, null, {
                reason: machine === null ? 'The machine for previews is gone.' : `${open} previews are already open, the most this project allows.`,
            });

            return null;
        }

        const source = await project.production();
        const name = (await project.environments().where('name', `PR #${number}`).exists()) ? `PR #${number} preview` : `PR #${number}`;
        const machines = new Map<number, Machine>();
        for (const machineId of await source.nodes().pluck<number>('machine_id')) {
            machines.set(Number(machineId), machine);
        }

        const addresses: string[] = [];
        let environment: ProjectEnvironment;
        try {
            [environment] = await this.environments.create(
                project,
                source,
                name,
                machines,
                settings.copy_data,
                user,
                (spec, original) => this.adjust(spec, original, settings, number, head, addresses),
                { pull_request: number, head },
            );
        } catch (e) {
            if (!isUniqueViolation(e)) throw e;
            return this.find(project, number);
        }
        await Activity.record(workspace, 'project.preview', `#${number} in ${project.name}`, machine, user, { commit: head.slice(0, 7) });

        return environment;
    }

    async updated(project: Project, number: number, head: string): Promise<void> {
        const environment = await this.find(project, number);
        const user = await this.actor(project);
        const repo = Previews.settings(project).repo.toLowerCase();
        if (environment === null || user === null || environment.head === head) return;
        const workspace = await project.related<Workspace>('workspace');

        const apps: [ProjectNode, Machine, Spec][] = [];
        for (const appNode of (await environment.nodes().where('kind', 'app').with('machine').get()) as ProjectNode[]) {
            const machine = await appNode.related<Machine>('machine');
            if (machine.workspace_id !== project.workspace_id) continue;
            const last = await Placement.latestDeploy(machine, appNode.name);
            const spec: Spec = { ...(jobSpec(last) ?? {}) };
            if (last === null || Previews.repoOf(spec) !== repo) continue;
            // A preview opened before previews stopped running a pull request's own Compose file.
            if (Previews.runsOwnCompose(spec)) {
                await Activity.system(workspace, 'project.preview_skipped', `#${number} in ${project.name}`, null, { reason: Previews.composeReason(appNode.name) });

                return;
            }
            apps.push([appNode, machine, spec]);
        }

        let all = true;
        for (const [, machine, spec] of apps) {
            if ((await this.queue.unavailable(machine, 'deploy')) !== null) {
                all = false;
                continue;
            }
            // A preview opened before its build stopped getting Production's secrets still holds them.
            const sent = Previews.withoutSecrets(spec);
            sent.commit = head;
            try {
                await this.queue.deploy(machine, user, sent);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
                all = false;
            }
        }
        if (!all) return;
        await environment.forceFill({ head }).save();
        await Activity.record(workspace, 'project.preview_update', `#${number} in ${project.name}`, null, user, { commit: head.slice(0, 7) });
    }

    async closed(project: Project, number: number): Promise<void> {
        const environment = await this.find(project, number);
        const workspace = await project.related<Workspace>('workspace');
        const user = (await this.actor(project)) ?? (await workspace.related<User | null>('owner'));
        if (environment === null || user === null) return;
        await Activity.record(workspace, 'project.preview_closed', `#${number} in ${project.name}`, null, user);
        await this.environments.remove(environment, true, user);
    }

    async closeAll(project: Project, user: User): Promise<number> {
        const workspace = await project.related<Workspace>('workspace');
        const open = await project.environments().whereNotNull('pull_request').get();
        for (const environment of open) {
            await Activity.record(workspace, 'project.preview_closed', `#${environment.pull_request} in ${project.name}`, null, user);
            await this.environments.remove(environment, true, user);
        }

        return open.length;
    }

    find(project: Project, number: number): Promise<ProjectEnvironment | null> {
        return project.environments().where('pull_request', number).first();
    }

    private async actor(project: Project): Promise<User | null> {
        const id = Previews.settings(project).user_id;
        const user = id === null ? null : await User.query().find(id);
        const workspace = await project.related<Workspace>('workspace');

        return user !== null && (await workspace.allows(user, WorkspacePermission.ManageMachines)) ? user : null;
    }

    // None of Production's secrets: anyone who can push a branch can read a preview's settings.
    private adjust(spec: Spec, original: ProjectNode, settings: PreviewSettings, number: number, head: string, addresses: string[]): Spec {
        if (Previews.repoOf(spec) === settings.repo.toLowerCase()) {
            // opened() already refuses these; this covers a deploy that lands while the preview is made.
            if (Previews.runsOwnCompose(spec)) {
                throw new RuntimeException('it runs its repository’s own Compose file, which can control Docker on the machine.');
            }
            spec.commit = head;
        }
        if (settings.domain !== null) {
            let address = Previews.address(original.name, number, settings.domain);
            for (let i = 2; addresses.includes(address); i++) {
                address = Previews.address(`${original.name}-${i}`, number, settings.domain);
            }
            addresses.push(address);
            spec.domains = [address];
        }

        const given = isRecord(spec.env) || Array.isArray(spec.env) ? (spec.env as Record<string, unknown>) : {};
        const hadKey = Object.prototype.hasOwnProperty.call(given, 'APP_KEY');
        spec = Previews.withoutSecrets(spec);
        if (hadKey) {
            spec.env = { ...(spec.env as Record<string, string>), APP_KEY: `base64:${randomBytes(32).toString('base64')}` };
        }

        return spec;
    }

    /**
     * A deploy spec with no secret left anywhere a pull request's code can read it: the running
     * app's settings, what its build is given (build arguments and the build's env file, which
     * the pull request's own Dockerfile reads), and commands with a secret typed into them.
     */
    static withoutSecrets(given: Spec): Spec {
        const spec: Spec = { ...given };
        const keep = (values: unknown): Record<string, string> =>
            Object.fromEntries(Object.entries(asStrings(values)).filter(([name, value]) => !Previews.secret(name) && !Previews.secretValue(value)));
        spec.env = keep(spec.env ?? []);

        if (isRecord(spec.build) || Array.isArray(spec.build)) {
            const build: Spec = { ...(spec.build as Spec) };
            const args = keep(build.args ?? []);
            if (Object.keys(args).length === 0) {
                delete build.args;
            } else {
                build.args = args;
            }
            for (const command of ['install_command', 'build_command', 'start_command']) {
                if (typeof build[command] === 'string' && Previews.secretValue(build[command])) delete build[command];
            }
            spec.build = build;
        }
        for (const command of ['release_command', 'post_deploy_command']) {
            if (typeof spec[command] === 'string' && Previews.secretValue(spec[command])) delete spec[command];
        }

        // The build's env file repeats the settings a framework bakes into its pages.
        const files: Spec = isRecord(spec.files) || Array.isArray(spec.files) ? { ...(spec.files as Spec) } : {};
        const file = BuildSettings.BUILD_ENV_FILE;
        if (typeof files[file] === 'string') {
            const lines = files[file].split('\n').filter((line) => {
                const at = line.indexOf('=');
                const [name, value] = at === -1 ? [line, ''] : [line.slice(0, at), line.slice(at + 1)];

                return trim(line) !== '' && !Previews.secret(name) && !Previews.secretValue(trim(value, '"'));
            });
            if (lines.length === 0) {
                delete files[file];
            } else {
                files[file] = lines.join('\n') + '\n';
            }
            spec.files = files;
        }

        return spec;
    }

    static secret(name: string): boolean {
        return /(KEY|SECRET|TOKEN|PASSWORD|PASS|PWD|CREDENTIAL|PRIVATE|DSN|AUTH|SALT|SIGNING|WEBHOOK)/i.test(name);
    }

    static secretValue(value: string): boolean {
        return (
            // A setting that points at a secret in OpenBao: the machine would be handed a token for it.
            value.startsWith(SecretReferences.SCHEME) ||
            /[a-z][a-z0-9+.-]*:\/\/[^/\s@]+@/i.test(value) ||
            /hooks\.slack\.com\/|discord(app)?\.com\/api\/webhooks\/|-----BEGIN [A-Z ]*PRIVATE KEY/i.test(value) ||
            /(?<![A-Za-z0-9])(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(sk|rk)_(live|test)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{36}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+)/.test(value)
        );
    }

    static address(appName: string, number: number, domain: string): string {
        const suffix = `-pr-${number}`;

        return `${Buffer.from(appName).subarray(0, 63 - suffix.length).toString().replace(/^-+|-+$/g, '')}${suffix}.${domain}`;
    }
}
