/**
 * App\Support\Integrations\DockerHub\DockerHubProvider: a Docker Hub account, with a
 * username and a personal access token. It lists the repositories and tags of the account
 * and the organizations named for it when you deploy, keeps the workspace's docker.io
 * registry login so private images pull, redeploys apps when a new image is pushed, and
 * says when an app's tag has a newer image.
 */
import { DockerHubApp } from '@/server/models/DockerHubApp';
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { DockerHubClient } from './DockerHubClient';
import { DockerHubRepositories } from './DockerHubRepositories';

export class DockerHubProvider extends Provider {
    static readonly MAX_ORGANIZATIONS = 10;

    override readonly contracts: readonly ProviderContract[] = [];

    key(): string {
        return DockerHubRepositories.PROVIDER;
    }

    name(): string {
        return 'Docker Hub';
    }

    override multipleAccounts(): boolean {
        return false;
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'username',
                label: Provider.t('Username'),
                secret: false,
                help: Provider.t('Your Docker ID, the name you sign in to Docker Hub with.'),
                placeholder: Provider.t('your-docker-id'),
                rules: ['required', 'string', 'max:255', 'regex:' + DockerHubRepositories.NAMESPACE_PATTERN],
            }),
            new ConnectField({
                key: 'token',
                label: Provider.t('Personal access token'),
                help: Provider.t('Make one with Read-only access in Account settings › Personal access tokens. That lets ServerOS list your repositories and tags and pull private images. It never pushes or changes anything at Docker Hub.'),
                link: 'https://app.docker.com/settings/personal-access-tokens',
                linkLabel: Provider.t('Make one on Docker Hub'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:8', 'max:255', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'organizations',
                label: Provider.t('Organizations'),
                secret: false,
                help: Provider.t('Optional. The organizations whose repositories you want to deploy too, separated by commas. Docker Hub’s API can’t list them for a token.'),
                placeholder: Provider.t('acme, acme-labs'),
                rules: ['nullable', 'string', 'max:500'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Images, Capability.PushDeploys];
    }

    override describe(capability: Capability): string {
        return capability === Capability.PushDeploys
            ? Provider.t('Redeploys an app with the new image when one is pushed to its tag, through a webhook you add in Docker Hub. Docker Hub’s API can’t add webhooks, so ServerOS gives you the address to paste.')
            : capability.description();
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const username = String(credentials.username ?? '').trim().toLowerCase();
        const organizations = DockerHubRepositories.organizations(credentials.organizations ?? null);
        if (organizations.length > DockerHubProvider.MAX_ORGANIZATIONS) {
            throw new IntegrationFailed(Provider.t('Name up to :count organizations.', { count: DockerHubProvider.MAX_ORGANIZATIONS }), IntegrationFailed.INVALID, null, 'organizations');
        }

        const client = new DockerHubClient(username, String(credentials.token ?? ''));
        await client.accessToken();
        let repositories = await client.count(username);
        for (const organization of organizations) {
            try {
                repositories += await client.count(organization);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                if (e.refusedCredentials() || e.reason === IntegrationFailed.UNAVAILABLE || e.reason === IntegrationFailed.RATE_LIMITED) throw e;

                throw new IntegrationFailed(Provider.t('Docker Hub can’t find the organization :name, or this account can’t see it.', { name: organization }), e.reason, e.status, 'organizations');
            }
        }

        return new ConnectedAccount(
            username,
            { username, organizations: organizations.length === 0 ? null : organizations.join(', '), repositories },
            { username, organizations: organizations.join(', ') },
        );
    }

    override async connected(integration: Integration): Promise<void> {
        await DockerHubRepositories.forget(integration);
        await DockerHubRepositories.make().syncLogin(integration);
        const workspace = await integration.related<Workspace>('workspace');
        const machineIds = (await workspace.machines().pluck('id')) as number[];
        await DockerHubApp.query()
            .whereNull('integration_id')
            .whereIn('machine_id', machineIds.length === 0 ? [0] : machineIds)
            .update({ integration_id: integration.id });
    }

    override async summary(integration: Integration): Promise<string> {
        const count = Math.trunc(Number(integration.meta?.repositories ?? 0)) || 0;
        const user = String(integration.meta?.username ?? integration.label);

        return count === 1 ? Provider.t('@:user · 1 repository', { user }) : Provider.t('@:user · :count repositories', { user, count });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = integration.meta ?? {};
        const facts = [
            { label: Provider.t('Signed in as'), value: '@' + String(meta.username ?? integration.credential('username')) },
            { label: Provider.t('Repositories'), value: String(meta.repositories ?? 0) },
        ];
        if (typeof meta.organizations === 'string' && meta.organizations !== '') facts.push({ label: Provider.t('Organizations'), value: meta.organizations });

        return facts;
    }

    override async usage(integration: Integration): Promise<string[]> {
        const login = await DockerHubRepositories.make().loginState(integration);
        const apps = await DockerHubApp.query().where('integration_id', integration.id).get();
        const watching = apps.filter((app) => app.redeploy_on_push === true).length;

        const out = [
            login.state === 'linked'
                ? Provider.t('Deploys pull private images from Docker Hub with this account.')
                : login.state === 'other'
                  ? Provider.t('Deploys pull from Docker Hub with the login for :name saved in Settings, not this account.', { name: String(login.username) })
                  : Provider.t('Deploys don’t sign in to Docker Hub.'),
        ];
        out.push(
            apps.length === 0
                ? Provider.t('Its repositories are listed when you deploy an image.')
                : apps.length === 1
                  ? Provider.t('1 app is deployed from an image here.')
                  : Provider.t(':count apps are deployed from images here.', { count: apps.length }),
        );
        if (watching > 0) {
            out.push(watching === 1 ? Provider.t('1 app redeploys when a new image is pushed.') : Provider.t(':count apps redeploy when a new image is pushed.', { count: watching }));
        }

        return out;
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const out: string[] = [];
        if ((await DockerHubRepositories.make().loginState(integration)).state === 'linked') {
            out.push(Provider.t('Deploys stop pulling private images from Docker Hub: the registry login goes with the account.'));
        }
        const watching = await DockerHubApp.query().where('integration_id', integration.id).where('redeploy_on_push', true).count();
        if (watching > 0) {
            out.push(
                watching === 1
                    ? Provider.t('1 app stops redeploying when a new image is pushed, and its webhook address stops working.')
                    : Provider.t(':count apps stop redeploying when a new image is pushed, and their webhook addresses stop working.', { count: watching }),
            );
        }

        return out;
    }

    override async disconnect(integration: Integration): Promise<string | null> {
        await DockerHubRepositories.forget(integration);
        const removed = await DockerHubRepositories.make().removeLogin(integration);
        await DockerHubApp.query().where('integration_id', integration.id).update({ redeploy_on_push: false, hook_key: null, hook_token: null });

        return removed ? Provider.t('Disconnected :name and removed its Docker Hub registry login. Nothing changed at Docker Hub.', { name: integration.label }) : null;
    }
}
