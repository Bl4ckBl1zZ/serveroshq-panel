/**
 * App\Support\Integrations\GitLab\GitLabHooks: the webhooks ServerOS keeps on GitLab
 * projects: one per project while any of its apps deploys each push, none once no app does.
 */
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { app as container } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { GitLabProjectHook } from '@/server/models/GitLabProjectHook';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { IntegrationFailed } from '../IntegrationFailed';
import { GitLabClient } from './GitLabClient';
import { GitLabRepositories } from './GitLabRepositories';

type Row = Record<string, unknown>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value !== null && typeof value === 'object' ? Object.values(value) : []);
const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);

export interface GitLabApp {
    machine: Machine;
    app: string;
    integration: Integration;
    path: string;
    push: { on: boolean; branch: string; onlyNewest: boolean };
}

export interface GitLabProjectRow {
    path: string;
    url: string;
    apps: { machine: string; app: string; href: string; push: boolean; branch: string }[];
    hook: { state: string; lastPushAt: string | null } | null;
}

/** The repo of the app's last deploy (AppVersionController::lastDeployOf, which imports this class). */
async function lastRepo(machine: Machine, app: string): Promise<unknown> {
    const { AppVersionController } = await import('@/server/http/controllers/AppVersionController');
    const job = (await AppVersionController.lastDeployOf(machine, app)) as DaemonJob | null;
    const command = (job?.command ?? null) as Row | null;
    const spec = isRow(command?.job) ? command.job : null;

    return spec?.repo ?? null;
}

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

export class GitLabHooks {
    static readonly phpClass = 'App\\Support\\Integrations\\GitLab\\GitLabHooks';

    constructor(private readonly repositories: GitLabRepositories = container.bound(GitLabRepositories.phpClass) ? container.make<GitLabRepositories>(GitLabRepositories.phpClass) : new GitLabRepositories()) {}

    static make(): GitLabHooks {
        return container.bound(GitLabHooks.phpClass) ? container.make<GitLabHooks>(GitLabHooks.phpClass) : new GitLabHooks();
    }

    static url(hook: GitLabProjectHook | string): string {
        return String(config('app.url') ?? '').replace(/\/+$/, '') + '/api/gitlab/webhook/' + (hook instanceof GitLabProjectHook ? hook.uuid : hook);
    }

    /** The project's webhook, added at GitLab when it isn't there yet. @throws IntegrationFailed */
    async ensure(integration: Integration, path: string): Promise<GitLabProjectHook> {
        return Cache.lock(`gitlab-hook:${integration.id}:${path.toLowerCase()}`, 30).block(10, async (): Promise<GitLabProjectHook> => {
            const client = GitLabRepositories.client(integration);
            const project = GitLabClient.project(path);
            const row = await this.row(integration, path);

            if (row !== null) {
                try {
                    await client.get(GitLabClient.project(row.project) + '/hooks/' + row.hook_id);

                    return row;
                } catch (e) {
                    if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
                    await row.delete();
                }
            }

            const uuid = Str.uuid();
            const secret = Str.random(48);
            let found: Row;
            let made: Row;
            try {
                found = await client.get(project);
                made = await client.post(project + '/hooks', {
                    url: GitLabHooks.url(uuid),
                    token: secret,
                    name: 'ServerOS',
                    description: 'Deploys pushes to the apps ServerOS made from this project.',
                    push_events: true,
                    tag_push_events: false,
                    merge_requests_events: false,
                    enable_ssl_verification: true,
                });
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                if (e.reason === IntegrationFailed.PERMISSION) {
                    throw new IntegrationFailed(
                        t('GitLab didn’t let this token add a webhook to :project. It needs the api scope, from an account that’s a Maintainer of the project.', { project: path }),
                        IntegrationFailed.PERMISSION,
                        e.status,
                    );
                }
                if (e.reason === IntegrationFailed.NOT_FOUND) {
                    throw new IntegrationFailed(t('GitLab can’t find :project with this token. It may have been moved or deleted.', { project: path }), IntegrationFailed.NOT_FOUND, e.status);
                }
                if (e.reason === IntegrationFailed.INVALID) {
                    throw new IntegrationFailed(t('GitLab couldn’t add the webhook: :reason', { reason: e.message }), IntegrationFailed.INVALID, e.status);
                }
                throw e;
            }
            if (!Number.isInteger(made.id) || !Number.isInteger(found.id)) {
                throw new IntegrationFailed(t('GitLab added the webhook but didn’t say which one it is.'));
            }

            return GitLabProjectHook.query().create({
                uuid,
                integration_id: integration.id,
                project_id: found.id,
                project: typeof found.path_with_namespace === 'string' ? found.path_with_namespace : path,
                hook_id: made.id,
                secret,
            });
        });
    }

    /** Takes off the webhooks no app needs any more. */
    async sync(workspace: Workspace): Promise<void> {
        const needed = new Set<string>();
        for (const app of await this.apps(workspace)) {
            if (app.push.on) needed.add(app.integration.id + ':' + app.path.toLowerCase());
        }
        const hooks = await GitLabProjectHook.query()
            .whereIn('integration_id', workspace.integrations().where('provider', GitLabRepositories.PROVIDER).select('id'))
            .with('integration')
            .get();
        for (const hook of hooks) {
            if (!needed.has(hook.integration_id + ':' + hook.project.toLowerCase())) await this.remove(hook);
        }
    }

    /** How many webhooks were taken off. */
    async removeAll(integration: Integration): Promise<number> {
        let removed = 0;
        for (const hook of await GitLabProjectHook.query().where('integration_id', integration.id).get()) {
            hook.setRelation('integration', integration);
            removed += (await this.remove(hook)) ? 1 : 0;
        }

        return removed;
    }

    /** Takes the webhook off GitLab. One GitLab won't take off is kept, so it's tried again later. */
    async remove(hook: GitLabProjectHook): Promise<boolean> {
        const integration = (await hook.related<Integration>('integration'))!;
        try {
            await GitLabRepositories.client(integration).delete(GitLabClient.project(hook.project) + '/hooks/' + hook.hook_id);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if (e.reason !== IntegrationFailed.NOT_FOUND) return false;
        }
        await hook.delete();

        return true;
    }

    /**
     * An app's container was removed: once none of its containers is left, a GitLab app
     * stops deploying each push, and its webhook goes when no other app needs it.
     */
    async removed(machine: Machine, key: string, before: Row, inventory: Row): Promise<boolean> {
        const gone = list(before.services).find((service) => isRow(service) && service.key === key);
        const release = isRow(gone) ? AppReleases.parse(typeof gone.name === 'string' ? gone.name : null) : null;
        if (release === null) return false;
        const app = release.app;
        for (const service of list(inventory.services)) {
            if (isRow(service) && AppReleases.parse(typeof service.name === 'string' ? service.name : null)?.app === app) return false;
        }
        const workspace = (await machine.related<Workspace>('workspace'))!;
        if (!DeployOnPush.setting(machine, app).on || !(await this.repositories.onConnectedInstance(workspace, await lastRepo(machine, app)))) {
            return false;
        }

        const settings = structuredClone((machine.app_settings ?? {}) as Record<string, Row>);
        settings[app] = { ...(isRow(settings[app]) ? settings[app] : {}), deploy_on_push: false };
        await machine.forceFill({ app_settings: settings }).save();
        await Activity.system(workspace, 'app.settings', app, machine, { deploy_on_push: false });

        return true;
    }

    /** The workspace's apps deployed from a connected GitLab account. */
    async apps(workspace: Workspace, only: Integration | null = null): Promise<GitLabApp[]> {
        if (!(await workspace.integrations().where('provider', GitLabRepositories.PROVIDER).exists())) return [];
        const apps: GitLabApp[] = [];
        for (const machine of await workspace.machines().orderBy('name').get()) {
            machine.setRelation('workspace', workspace);
            for (const app of Object.keys(await AppReleases.live(machine))) {
                const repo = await lastRepo(machine, app);
                const found = await this.repositories.find(workspace, typeof repo === 'string' ? repo : null);
                if (found === null || (only !== null && found[0].id !== only.id)) continue;
                apps.push({ machine, app, integration: found[0], path: found[1], push: DeployOnPush.setting(machine, app) });
            }
        }

        return apps;
    }

    /** The account's projects that apps are deployed from, with the apps and the state of the project's webhook at GitLab. */
    async projects(integration: Integration): Promise<GitLabProjectRow[]> {
        const instance = GitLabRepositories.instanceOf(integration);
        const hooks = new Map<string, GitLabProjectHook>();
        for (const hook of await GitLabProjectHook.query().where('integration_id', integration.id).get()) hooks.set(hook.project.toLowerCase(), hook);
        const client = GitLabRepositories.client(integration);
        const projects: Record<string, GitLabProjectRow> = {};
        const workspace = (await integration.related<Workspace>('workspace'))!;

        for (const app of await this.apps(workspace, integration)) {
            if ((await AppReleases.find(app.machine, app.app)) === null) continue;
            const key = app.path.toLowerCase();
            projects[key] ??= { path: app.path, url: instance + '/' + app.path, apps: [], hook: null };
            projects[key].apps.push({
                machine: app.machine.name,
                app: app.app,
                href: `/machines/${app.machine.id}/services/app:${app.app}`,
                push: app.push.on,
                branch: app.push.branch,
            });
        }

        for (const [key, project] of Object.entries(projects)) {
            const hook = hooks.get(key);
            let state = 'none';
            if (hook !== undefined) {
                try {
                    const live = await client.get(GitLabClient.project(hook.project) + '/hooks/' + hook.hook_id);
                    state = ['disabled', 'temporarily_disabled'].includes(String(live.alert_status ?? 'executable')) ? 'disabled' : 'active';
                } catch (e) {
                    if (!(e instanceof IntegrationFailed)) throw e;
                    state = e.reason === IntegrationFailed.NOT_FOUND ? 'missing' : 'unknown';
                }
            }
            project.hook = { state, lastPushAt: hook?.last_push_at?.toIso8601String() ?? null };
        }

        return Object.keys(projects)
            .sort()
            .map((key) => projects[key]);
    }

    private async row(integration: Integration, path: string): Promise<GitLabProjectHook | null> {
        const rows = await GitLabProjectHook.query().where('integration_id', integration.id).get();

        return rows.find((hook) => hook.project.toLowerCase() === path.toLowerCase()) ?? null;
    }
}
