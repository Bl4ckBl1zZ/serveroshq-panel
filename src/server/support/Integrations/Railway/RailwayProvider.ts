/**
 * Railway, through its public GraphQL API with an account token (every workspace) or a
 * workspace token (one workspace). Its account page lists every project and service the
 * token can see (RailwayInventory). See docs/integrations.md.
 */
import type { Integration } from '@/server/models/Integration';
import { Capability } from '../Capability';
import { rows } from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbStrimwidth } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { RailwayClient } from './RailwayClient';
import { type Inventory, RailwayInventory } from './RailwayInventory';
import { RailwayTokenContext } from './RailwayQueries';

type Row = Record<string, unknown>;

const meta = (integration: Integration): Row => (integration.meta ?? {}) as Row;

export class RailwayProvider extends Provider implements HasAccountPage {
    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage'];

    key(): string {
        return 'railway';
    }

    name(): string {
        return 'Railway';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('API token'),
                help: Provider.t(
                    'In Railway, open Account Settings › Tokens and make a token. With No workspace it’s an account token that reaches all your workspaces; pick a workspace to reach only that one. Project tokens don’t work here.',
                ),
                link: 'https://railway.com/account/tokens',
                linkLabel: Provider.t('Open Railway'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:200', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.ImportServices];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        let data: Row;
        try {
            data = await new RailwayClient(credentials.token ?? '').query(RailwayTokenContext);
        } catch (e) {
            if (e instanceof IntegrationFailed && (e.reason === IntegrationFailed.PERMISSION || e.reason === IntegrationFailed.CREDENTIALS)) {
                throw new IntegrationFailed(
                    Provider.t('Railway turned the token down. Use an account or workspace token, copied in full. Project tokens don’t work here.'),
                    IntegrationFailed.CREDENTIALS,
                    e.status,
                    'token',
                );
            }
            throw e;
        }

        const apiToken = (data.apiToken ?? {}) as Row;
        const names = rows(apiToken.workspaces)
            .map((workspace) => (typeof workspace.name === 'string' ? workspace.name.trim() : ''))
            .filter((name) => name !== '');
        if (names.length === 0) {
            throw new IntegrationFailed(
                Provider.t('This token can’t see any Railway workspace. Use an account token, or a token made for the workspace you want to import from.'),
                IntegrationFailed.INVALID,
                null,
                'token',
            );
        }

        return new ConnectedAccount(names.length === 1 ? names[0] : 'Railway', {
            workspaces: names.length,
            workspace: names.length === 1 ? names[0] : null,
            names: mbStrimwidth(names.join(', '), 0, 200, '…'),
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const workspace = meta(integration).workspace;
        if (typeof workspace === 'string' && workspace !== '') return Provider.t('Services in :workspace', { workspace });

        return Provider.t('Services in :count workspaces', { count: Math.trunc(Number(meta(integration).workspaces ?? 0)) || 0 });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const names = meta(integration).names;

        return [{ label: Provider.t('Workspaces'), value: typeof names === 'string' && names !== '' ? names : String(Math.trunc(Number(meta(integration).workspaces ?? 0)) || 0) }];
    }

    /** A new token can see other projects, so the next page load reads them again. */
    override async connected(integration: Integration): Promise<void> {
        await RailwayInventory.make().forget(integration);
    }

    async accountPage(integration: Integration): Promise<Row> {
        let inventory: Inventory | null = null;
        let error: string | null = null;
        try {
            inventory = await RailwayInventory.make().list(integration);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            error = e.message;
        }

        return { kind: 'railway', inventory, error };
    }
}
