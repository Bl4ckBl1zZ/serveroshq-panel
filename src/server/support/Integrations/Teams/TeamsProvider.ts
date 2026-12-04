/**
 * App\Support\Integrations\Teams\TeamsProvider: one Teams channel, through the webhook of
 * a Teams workflow made from the "Send webhook alerts to a channel" template. Each account
 * is a channel; it gets alerts, deploys or both.
 */
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { HasAccountPage } from '../HasAccountPage';
import { truthy } from '../php';
import type { PostsToChannels } from '../PostsToChannels';
import { Provider, type ProviderContract } from '../Provider';
import { SlackProvider } from '../Slack/SlackProvider';
import { TeamsCards } from './TeamsCards';
import { teamsWants } from './TeamsChat';
import { TeamsClient } from './TeamsClient';

export class TeamsProvider extends Provider implements HasAccountPage, PostsToChannels {
    static readonly HELP_URL = 'https://support.microsoft.com/en-us/office/create-incoming-webhooks-with-workflows-for-microsoft-teams-8ae491c7-0394-4861-ba59-055e33f75498';

    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage', 'PostsToChannels'];

    key(): string {
        return 'teams';
    }

    name(): string {
        return 'Microsoft Teams';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'webhook_url',
                label: Provider.t('Workflow webhook link'),
                help: Provider.t('In Teams, open the channel’s ⋯ menu › Workflows, pick “Send webhook alerts to a channel”, then copy the link it makes. Name the account after the channel. Each channel is its own account.'),
                link: TeamsProvider.HELP_URL,
                linkLabel: Provider.t('How to make one'),
                placeholder: 'https://…powerplatform.com/powerautomate/automations/direct/workflows/…',
                rules: ['required', 'string', 'max:2000', 'starts_with:https://'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.ChannelAlerts, Capability.DeployNotices];
    }

    override describe(capability: Capability): string {
        switch (capability) {
            case Capability.ChannelAlerts:
                return Provider.t('Posts a card for each alert with a link to it in ServerOS, and a second card when a monitor or machine is fixed. A workflow can’t change a card it posted.');
            case Capability.DeployNotices:
                return Provider.t('Posts a card for each deploy with its commit and who started it, and a link to it in ServerOS.');
            default:
                return capability.description();
        }
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        TeamsClient.check(credentials.webhook_url ?? '');
        return new ConnectedAccount(Provider.t('Teams channel'), { checked: 'format' });
    }

    static wants(integration: Integration, purpose: string): boolean {
        return teamsWants(integration, purpose);
    }

    override async summary(integration: Integration): Promise<string> {
        const alerts = TeamsProvider.wants(integration, 'alerts');
        const deploys = TeamsProvider.wants(integration, 'deploys');
        if (alerts && deploys) return Provider.t('Alerts and deploys');
        if (alerts) return Provider.t('Alerts');
        if (deploys) return Provider.t('Deploys');
        return Provider.t('Posts nothing yet');
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        return [
            { label: Provider.t('Alerts'), value: TeamsProvider.wants(integration, 'alerts') ? Provider.t('On') : Provider.t('Off') },
            { label: Provider.t('Deploys'), value: TeamsProvider.wants(integration, 'deploys') ? Provider.t('On') : Provider.t('Off') },
        ];
    }

    override async usage(integration: Integration): Promise<string[]> {
        return [
            TeamsProvider.wants(integration, 'alerts') ? Provider.t('Alerts are posted here as cards, and a second card says when a monitor or machine is fixed.') : null,
            TeamsProvider.wants(integration, 'deploys') ? Provider.t('Each deploy is posted here as a card.') : null,
            Provider.t('Buttons that act in Teams need a Teams bot, which ServerOS doesn’t have yet, so the cards link to ServerOS instead.'),
        ].filter((line): line is string => truthy(line));
    }

    override async dependents(integration: Integration): Promise<string[]> {
        return TeamsProvider.wants(integration, 'alerts') || TeamsProvider.wants(integration, 'deploys') ? [Provider.t('This Teams channel stops getting cards.')] : [];
    }

    settingsRules(): Record<string, string[]> {
        return { alerts: ['required', 'boolean'], deploys: ['required', 'boolean'] };
    }

    async settings(integration: Integration, data: Record<string, unknown>): Promise<Record<string, unknown>> {
        return { ...(integration.settings ?? {}), alerts: truthy(data.alerts), deploys: truthy(data.deploys) };
    }

    async sendTest(integration: Integration): Promise<string> {
        const workspace = await integration.related<Workspace>('workspace');
        await new TeamsClient(integration.credential('webhook_url')).postCard(TeamsCards.test(workspace.name, workspace.url('/integrations/' + integration.id)));
        return Provider.t('Teams took the test card. It shows in the channel in a moment.');
    }

    async accountPage(integration: Integration): Promise<Record<string, unknown>> {
        return {
            kind: 'teams',
            alerts: TeamsProvider.wants(integration, 'alerts'),
            deploys: TeamsProvider.wants(integration, 'deploys'),
            posts: await SlackProvider.posts(integration, () => null),
        };
    }
}
