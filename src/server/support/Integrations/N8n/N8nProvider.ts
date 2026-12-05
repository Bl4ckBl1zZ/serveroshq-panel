/**
 * App\Support\Integrations\N8n\N8nProvider: n8n, on n8n Cloud or self-hosted. ServerOS
 * starts its workflows from a workflow step (N8nStep) and makes a starter workflow there
 * that calls the ServerOS API (N8nStarter).
 */
import { Carbon } from '@/server/laravel/carbon';
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';
import { Capability } from '../Capability';
import { rawurlencode } from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { PinnedAddress } from '../PinnedAddress';
import { Provider, type ProviderContract } from '../Provider';
import { N8nClient } from './N8nClient';
import { N8nStarter } from './N8nStarter';
import { N8nWorkflows } from './N8nWorkflows';

type Row = Record<string, unknown>;

const int = (value: unknown): number => Math.trunc(Number(value ?? 0)) || 0;
const workspaceOf = async (integration: Integration): Promise<Workspace> => (await integration.related<Workspace>('workspace'))!;

export class N8nProvider extends Provider implements HasAccountPage {
    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage'];

    key(): string {
        return 'n8n';
    }

    name(): string {
        return 'n8n';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'url',
                label: Provider.t('n8n address'),
                secret: false,
                help: Provider.t('The address you open n8n at, like https://acme.app.n8n.cloud or your own.'),
                placeholder: 'https://acme.app.n8n.cloud',
                rules: ['required', 'string', 'max:200'],
            }),
            new ConnectField({
                key: 'token',
                label: Provider.t('API key'),
                help: Provider.t('In n8n, open Settings › n8n API and make a key. If it has scopes, give it workflow:list, workflow:read, workflow:create, workflow:activate and credential:create.'),
                placeholder: Provider.t('Paste the key'),
                rules: ['required', 'string', 'min:20', 'max:2000', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Workflows, Capability.ServerOsApi];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const instance = N8nClient.normalise(credentials.url ?? null);
        if (instance === null) {
            throw new IntegrationFailed(Provider.t('That isn’t an n8n address. Use the https:// address you open n8n at.'), IntegrationFailed.INVALID, null, 'url');
        }
        const client = new N8nClient(instance, String(credentials.token ?? ''));

        const workflows = await client.workflows();
        const described = workflows.map((w) => N8nWorkflows.describe(w, instance));
        const host = PinnedAddress.host(instance);

        return new ConnectedAccount(
            host,
            {
                instance,
                workflows: workflows.length,
                active: workflows.filter((w) => Boolean(w.active ?? false)).length,
                webhooks: described.filter((w) => w.webhook !== null && w.problem === null).length,
            },
            { url: instance },
        );
    }

    override async summary(integration: Integration): Promise<string> {
        const count = int(((integration.meta ?? {}) as Row).workflows);
        const host = PinnedAddress.host(N8nWorkflows.instance(integration));

        return count === 1 ? Provider.t('1 workflow on :host', { host }) : Provider.t(':count workflows on :host', { count, host });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = (integration.meta ?? {}) as Row;

        return [
            { label: Provider.t('Address'), value: PinnedAddress.host(N8nWorkflows.instance(integration)) },
            { label: Provider.t('Workflows'), value: Provider.t(':count, :active on', { count: int(meta.workflows), active: int(meta.active) }) },
            { label: Provider.t('With a webhook'), value: String(int(meta.webhooks)) },
        ];
    }

    override async usage(integration: Integration): Promise<string[]> {
        const users = await N8nWorkflows.users(await workspaceOf(integration), integration);
        const out = [
            users.length === 0
                ? Provider.t('No ServerOS workflow starts one of its workflows yet. Add a Run an n8n workflow step to one.')
                : users.length === 1
                  ? Provider.t(':name starts an n8n workflow here.', { name: users[0].name })
                  : Provider.t(':count ServerOS workflows start n8n workflows here.', { count: users.length }),
        ];
        const starter = N8nStarter.of(integration);
        if (starter !== null) {
            out.push(
                Provider.t('ServerOS made the starter workflow :name here :when, with a read-only API key.', {
                    name: starter.name,
                    when: Carbon.parse(starter.at).diffForHumans(),
                }),
            );
        }

        return out;
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const users = await N8nWorkflows.users(await workspaceOf(integration), integration);
        const out: string[] = [];
        if (users.length > 0) {
            out.push(
                users.length === 1
                    ? Provider.t(':name can’t start its n8n step any more.', { name: users[0].name })
                    : Provider.t(':count workflows can’t start their n8n steps any more.', { count: users.length }),
            );
        }
        if ((await N8nStarter.key(integration)) !== null) {
            out.push(Provider.t('The API key ServerOS made for the starter workflow is revoked, so n8n can’t call ServerOS with it.'));
        }

        return out;
    }

    override async disconnect(integration: Integration): Promise<string | null> {
        await N8nWorkflows.forget(integration);
        const key = await N8nStarter.key(integration);
        if (key === null) return null;
        await key.revoke();

        return Provider.t('Disconnected :name and revoked the API key ServerOS made for n8n.', { name: integration.label });
    }

    async accountPage(integration: Integration): Promise<Row> {
        const instance = N8nWorkflows.instance(integration);
        const workspace = await workspaceOf(integration);
        const users = await N8nWorkflows.users(workspace, integration);
        const byWorkflow: Record<string, { id: number; name: string; enabled: boolean; href: string }[]> = Object.create(null);
        for (const user of users) {
            for (const id of user.n8n) {
                (byWorkflow[id] ??= []).push({ id: user.id, name: user.name, enabled: user.enabled, href: '/workflows/' + user.id });
            }
        }

        let error: string | null = null;
        let workflows: Awaited<ReturnType<N8nWorkflows['list']>> = [];
        try {
            workflows = await N8nWorkflows.make().list(integration, true);
            await integration
                .forceFill({
                    meta: {
                        ...((integration.meta ?? {}) as Row),
                        workflows: workflows.length,
                        active: workflows.filter((w) => w.active).length,
                        webhooks: workflows.filter((w) => w.webhook !== null && w.problem === null).length,
                    },
                })
                .save();
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            error = e.message;
        }

        const starter = N8nStarter.of(integration);
        const key = await N8nStarter.key(integration);

        return {
            instance,
            error,
            workflows: workflows.map((w) => ({
                id: w.id,
                name: w.name,
                active: w.active,
                href: instance + '/workflow/' + rawurlencode(w.id),
                webhook: w.webhook === null ? null : { node: w.webhook.node, method: w.webhook.method, answers: w.webhook.answers },
                problem: w.problem,
                usedBy: byWorkflow[w.id] ?? [],
            })),
            api: {
                baseUrl: N8nStarter.apiBase(),
                keysHref: '/settings/api',
                docsUrl: DocsUrl.page('guides', 'api'),
                examples: await N8nStarter.examples(workspace),
            },
            starter:
                starter === null
                    ? null
                    : {
                          name: starter.name,
                          href: instance + '/workflow/' + rawurlencode(starter.workflow),
                          at: starter.at,
                          key: key === null ? null : { name: key.name, prefix: key.token_prefix, lastUsedAt: key.last_used_at?.toIso8601String() ?? null },
                          credential: starter.credential !== null,
                      },
        };
    }
}
