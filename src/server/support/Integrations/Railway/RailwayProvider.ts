/**
 * Railway, through its public GraphQL API with an account token (every workspace) or a
 * workspace token (one workspace). Its account page lists every project and service the
 * token can see (RailwayInventory), and makes new ones there (RailwayCreate). See
 * docs/integrations.md.
 */
import { Gate } from '@/server/auth/gate';
import { transChoice } from '@/server/laravel/translator';
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { Capability } from '../Capability';
import { rows } from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { AccountPageOptions, HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbStrimwidth } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { RailwayClient } from './RailwayClient';
import { RailwayCreate } from './RailwayCreate';
import { RailwayImport } from './RailwayImport';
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
        return [Capability.ImportServices, Capability.ServiceUsage, Capability.ManageServices, Capability.CreateServices];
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

    /**
     * The `account` prop: the inventory, what's imported, and for people who can change things,
     * where a new service can go (`create`, from the same inventory, so no more requests). The
     * page's Refresh reads Railway again unless the kept copy is under 30 seconds old.
     */
    async accountPage(integration: Integration, options: AccountPageOptions = {}): Promise<Row> {
        let inventory: Inventory | null = null;
        let error: string | null = null;
        try {
            const inventories = RailwayInventory.make();
            inventory = options.refresh === true ? await inventories.refreshed(integration) : await inventories.list(integration);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            error = e.message;
        }
        const canImport = await Gate.allows(this.ability(), await integration.related<Workspace>('workspace'));

        return {
            kind: 'railway',
            inventory,
            error,
            imported: await RailwayImport.make().imported(integration),
            canImport,
            create: canImport && inventory !== null && this.can(Capability.CreateServices) ? RailwayCreate.optionsFrom(inventory) : null,
        };
    }

    override async usage(integration: Integration): Promise<string[]> {
        const count = await RailwayImport.make().count(integration);

        return [count === 0 ? Provider.t('No services imported yet.') : transChoice(':count service imported into Services.|:count services imported into Services.', count, { count })];
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const count = await RailwayImport.make().count(integration);
        if (count === 0) return [];

        return [
            transChoice(
                ':count imported service stops updating. It stays in Services until you delete it.|:count imported services stop updating. They stay in Services until you delete them.',
                count,
                { count },
            ),
        ];
    }

    override async disconnectChoices(integration: Integration): Promise<{ key: string; label: string; detail: string }[]> {
        const count = await RailwayImport.make().count(integration);
        if (count === 0) return [];

        return [{ key: 'services', label: Provider.t('Delete the imported services too'), detail: transChoice(':count service and its links|:count services and their links', count, { count }) }];
    }

    override async disconnectWith(integration: Integration, chosen: string[]): Promise<string | null> {
        return RailwayImport.make().disconnect(integration, chosen.includes('services'));
    }
}
