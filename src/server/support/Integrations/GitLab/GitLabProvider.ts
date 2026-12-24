/**
 * App\Support\Integrations\GitLab\GitLabProvider: gitlab.com or a self-managed GitLab, as a
 * place to deploy code from, with a webhook per project for deploying each push.
 */
import { GitLabProjectHook } from '@/server/models/GitLabProjectHook';
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { HostsRepositories } from '../HostsRepositories';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { GitLabClient } from './GitLabClient';
import { GitLabHooks } from './GitLabHooks';
import { GitLabRepositories } from './GitLabRepositories';

const READS_CODE = ['read_repository', 'write_repository', 'api'];

export class GitLabProvider extends Provider implements HostsRepositories {
    override readonly contracts: readonly ProviderContract[] = ['HostsRepositories'];

    key(): string {
        return GitLabRepositories.PROVIDER;
    }

    name(): string {
        return 'GitLab';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('Access token'),
                help: Provider.t('A personal, group or project access token with the read_api and read_repository scopes. To deploy each push, give it api instead of read_api, from an account that’s a Maintainer of the project.'),
                link: 'https://gitlab.com/-/user_settings/personal_access_tokens?name=ServerOS&scopes=read_api,read_repository',
                linkLabel: Provider.t('Make one on gitlab.com'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:200', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'url',
                label: Provider.t('GitLab address'),
                secret: false,
                help: Provider.t('Keep gitlab.com, or use the address of your own GitLab.'),
                placeholder: GitLabClient.GITLAB_COM,
                rules: ['nullable', 'string', 'max:200'],
                value: GitLabClient.GITLAB_COM,
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Repositories, Capability.PushDeploys];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const instance = GitLabClient.normalise(credentials.url ?? null);
        if (instance === null) {
            throw new IntegrationFailed(Provider.t('That isn’t a GitLab address. Use the https:// address you open GitLab at, like https://gitlab.example.com.'));
        }
        const client = new GitLabClient(instance, String(credentials.token ?? ''));

        const user = await client.get('user');
        const username = user.username ?? null;
        if (typeof username !== 'string' || username === '') {
            throw new IntegrationFailed(Provider.t('That address answered, but not the way GitLab does. Check it’s your GitLab’s address.'));
        }

        let scopes: string[] | null = null;
        try {
            const self = await client.get('personal_access_tokens/self');
            const given = self.scopes ?? [];
            scopes = (Array.isArray(given) ? given : given !== null && typeof given === 'object' ? Object.values(given) : [given]).filter((s): s is string => typeof s === 'string');
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.refusedCredentials()) throw e;
        }
        if (scopes !== null && !scopes.some((scope) => READS_CODE.includes(scope))) {
            throw IntegrationFailed.hint(Provider.t('This token can’t read code. Make one with the read_api and read_repository scopes.'), IntegrationFailed.PERMISSION);
        }

        const host = GitLabClient.host(instance);

        return new ConnectedAccount(instance === GitLabClient.GITLAB_COM ? username : Provider.t(':user on :host', { user: username, host }), {
            username,
            instance,
            scopes: scopes === null ? null : scopes.join(', '),
            hooks: scopes === null ? null : scopes.includes('api'),
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const meta = (integration.meta ?? {}) as Record<string, unknown>;
        const username = String(meta.username ?? integration.label);

        return Provider.t('@:user on :host', { user: username, host: GitLabClient.host(GitLabRepositories.instanceOf(integration)) });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = (integration.meta ?? {}) as Record<string, unknown>;
        const facts = [
            { label: Provider.t('Signed in as'), value: '@' + String(meta.username ?? '') },
            { label: Provider.t('Address'), value: GitLabClient.host(GitLabRepositories.instanceOf(integration)) },
        ];
        if (typeof meta.scopes === 'string') facts.push({ label: Provider.t('Scopes'), value: meta.scopes });

        return facts;
    }

    async projects(integration: Integration): Promise<Record<string, unknown>[]> {
        return (await GitLabHooks.make().projects(integration)) as unknown as Record<string, unknown>[];
    }

    override async usage(integration: Integration): Promise<string[]> {
        const apps = await GitLabHooks.make().apps((await integration.related<Workspace>('workspace'))!, integration);
        const hooks = await GitLabProjectHook.query().where('integration_id', integration.id).count();
        const out: string[] = [];
        out.push(
            apps.length === 0
                ? Provider.t('Its projects are listed when you deploy your own code.')
                : apps.length === 1
                  ? Provider.t('1 app is deployed from a project here.')
                  : Provider.t(':count apps are deployed from projects here.', { count: apps.length }),
        );
        if (hooks > 0) {
            out.push(
                hooks === 1
                    ? Provider.t('1 project has a ServerOS webhook, so its pushes deploy.')
                    : Provider.t(':count projects have a ServerOS webhook, so their pushes deploy.', { count: hooks }),
            );
        }

        return out;
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const apps = await GitLabHooks.make().apps((await integration.related<Workspace>('workspace'))!, integration);
        const pushing = apps.filter((app) => app.push.on).length;
        const out: string[] = [];
        if (apps.length > 0) {
            out.push(
                apps.length === 1
                    ? Provider.t('1 app can’t deploy a private project or show commit messages from here any more.')
                    : Provider.t(':count apps can’t deploy private projects or show commit messages from here any more.', { count: apps.length }),
            );
        }
        if (pushing > 0) {
            out.push(
                pushing === 1
                    ? Provider.t('1 app stops deploying each push, and ServerOS takes its webhook off GitLab.')
                    : Provider.t(':count apps stop deploying each push, and ServerOS takes their webhooks off GitLab.', { count: pushing }),
            );
        }

        return out;
    }

    override async disconnect(integration: Integration): Promise<string | null> {
        const removed = await GitLabHooks.make().removeAll(integration);
        await GitLabRepositories.forget(integration);

        if (removed === 0) return null;

        return removed === 1
            ? Provider.t('Disconnected :name and took ServerOS’s webhook off 1 project.', { name: integration.label })
            : Provider.t('Disconnected :name and took ServerOS’s webhooks off :count projects.', { name: integration.label, count: removed });
    }
}
