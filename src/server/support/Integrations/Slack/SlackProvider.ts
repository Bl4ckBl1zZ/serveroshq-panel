/**
 * App\Support\Integrations\Slack\SlackProvider: a Slack workspace connected through this
 * install's Slack app (OAuth v2). It keeps the bot token, and which channel gets alerts
 * and which deploys.
 */
import type { Request } from '@/server/http/Request';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import { ChatPost } from '@/server/models/ChatPost';
import type { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import type { ConnectField } from '../ConnectField';
import type { ConnectsWithOAuth } from '../ConnectsWithOAuth';
import type { HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, asRecord, mbSubstr } from '../php';
import type { PostsToChannels } from '../PostsToChannels';
import { Provider, type ProviderContract } from '../Provider';
import { SlackApp } from './SlackApp';
import { SlackBlocks } from './SlackBlocks';
import { SlackChat, slackChannel } from './SlackChat';
import { SlackClient } from './SlackClient';
import { slackEmailLinking } from './SlackPeople';

const CHANNELS_MINUTES = 2;
const MAX_PAGES = 5;

export interface SlackChannelOption {
    id: string;
    name: string;
    private: boolean;
    member: boolean;
}

export class SlackProvider extends Provider implements ConnectsWithOAuth, HasAccountPage, PostsToChannels {
    static readonly PURPOSES = ['alerts', 'deploys'];

    override readonly contracts: readonly ProviderContract[] = ['ConnectsWithOAuth', 'HasAccountPage', 'PostsToChannels'];

    key(): string {
        return 'slack';
    }

    name(): string {
        return 'Slack';
    }

    fields(): ConnectField[] {
        return [];
    }

    capabilities(): Capability[] {
        return [Capability.ChannelAlerts, Capability.AlertButtons, Capability.DeployNotices, Capability.SlashCommand];
    }

    override available(): boolean {
        return SlackApp.configured();
    }

    override unavailableNote(): string {
        return Provider.t('Buttons on alerts and /serveros need the ServerOS Slack app, which whoever runs this install sets up. Until then, alerts can go to a Slack webhook.');
    }

    override connectPath(): string {
        return '/integrations/oauth/slack';
    }

    authorizeUrl(state: string): string {
        return SlackApp.authorizeUrl(state);
    }

    async exchange(request: Request): Promise<ConnectedAccount> {
        const code = String(request.input('code') ?? '').trim();
        if (code === '' || Buffer.byteLength(code) > 500) {
            throw new IntegrationFailed(Provider.t('Slack didn’t send a sign-in code. Start connecting again.'), IntegrationFailed.CREDENTIALS);
        }
        const access = await new SlackClient().exchange(code, SlackApp.redirectUrl());
        if (access.is_enterprise_install === true || typeof asRecord(access.team).id !== 'string') {
            throw new IntegrationFailed(Provider.t('Add the app to one Slack workspace, not a whole Enterprise Grid organization.'), IntegrationFailed.INVALID);
        }
        const token = String(access.access_token ?? '');
        if ((access.token_type ?? 'bot') !== 'bot' || token === '') {
            throw new IntegrationFailed(Provider.t('Slack didn’t give ServerOS a bot token. Start connecting again.'), IntegrationFailed.CREDENTIALS);
        }
        const account = await this.verify({ bot_token: token });

        return new ConnectedAccount(
            account.label,
            {
                ...account.meta,
                app_id: typeof access.app_id === 'string' ? access.app_id : null,
                scopes: typeof access.scope === 'string' ? mbSubstr(access.scope, 0, 500) : null,
            },
            { bot_token: token },
        );
    }

    accountId(account: ConnectedAccount): string {
        return String(account.meta.team_id ?? '');
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const auth = await new SlackClient(credentials.bot_token ?? '').read('auth.test');
        const team = String(auth.team ?? 'Slack');

        return new ConnectedAccount(team, {
            team_id: typeof auth.team_id === 'string' ? auth.team_id : null,
            team,
            team_url: typeof auth.url === 'string' && auth.url.startsWith('https://') ? auth.url : null,
            bot_user_id: typeof auth.user_id === 'string' ? auth.user_id : null,
            bot: typeof auth.user === 'string' ? auth.user : null,
        });
    }

    /** The channel picked for alerts or deploys. */
    static channel(integration: Integration, purpose: string): { id: string; name: string } | null {
        return slackChannel(integration, purpose);
    }

    static emailLinking(integration: Integration): boolean {
        return slackEmailLinking(integration);
    }

    override async summary(integration: Integration): Promise<string> {
        const alerts = SlackProvider.channel(integration, 'alerts');
        const deploys = SlackProvider.channel(integration, 'deploys');
        if (alerts !== null && deploys !== null) return Provider.t('Alerts to #:alerts, deploys to #:deploys', { alerts: alerts.name, deploys: deploys.name });
        if (alerts !== null) return Provider.t('Alerts to #:channel', { channel: alerts.name });
        if (deploys !== null) return Provider.t('Deploys to #:channel', { channel: deploys.name });
        return Provider.t('Pick channels for alerts and deploys');
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const alerts = SlackProvider.channel(integration, 'alerts');
        const deploys = SlackProvider.channel(integration, 'deploys');
        const out: { label: string; value: string }[] = [];
        if (integration.meta?.team !== undefined && integration.meta?.team !== null) out.push({ label: Provider.t('Slack workspace'), value: String(integration.meta.team) });
        out.push({ label: Provider.t('Alerts'), value: alerts !== null ? '#' + alerts.name : '–' });
        out.push({ label: Provider.t('Deploys'), value: deploys !== null ? '#' + deploys.name : '–' });
        out.push({ label: Provider.t('People linked'), value: String((await this.people(integration)).length) });
        return out;
    }

    override async usage(integration: Integration): Promise<string[]> {
        const alerts = SlackProvider.channel(integration, 'alerts');
        const deploys = SlackProvider.channel(integration, 'deploys');

        return [
            alerts !== null
                ? Provider.t('Alerts go to #:channel, with buttons to check a monitor now, restart the service behind it and mute it for an hour. A fixed monitor or machine changes its alert to fixed.', { channel: alerts.name })
                : Provider.t('No channel gets alerts yet.'),
            deploys !== null ? Provider.t('Each deploy is posted to #:channel, with a button to roll back to the version before.', { channel: deploys.name }) : null,
            Provider.t('/serveros works in any channel of this Slack, for people linked to their ServerOS account.'),
        ].filter((line): line is string => line !== null && line !== '');
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const alerts = SlackProvider.channel(integration, 'alerts');
        const deploys = SlackProvider.channel(integration, 'deploys');
        return [alerts !== null ? Provider.t('Alerts stop going to #:channel.', { channel: alerts.name }) : null, deploys !== null ? Provider.t('Deploys stop going to #:channel.', { channel: deploys.name }) : null].filter(
            (line): line is string => line !== null && line !== '',
        );
    }

    override async disconnect(integration: Integration): Promise<string> {
        return Provider.t('Disconnected :name. The ServerOS app stays in your Slack until you remove it there.', { name: integration.label });
    }

    /**
     * The channels the app can see: public ones, and private ones it was added to.
     *
     * @throws IntegrationFailed
     */
    async channels(integration: Integration, fresh = false): Promise<SlackChannelOption[]> {
        const key = `integrations:${integration.id}:slack-channels`;
        const cached = await Cache.get(key);
        if (!fresh && cached !== null && typeof cached === 'object') {
            const kept: SlackChannelOption[] = [];
            for (const c of asList(cached)) {
                const r = asRecord(c);
                if (c !== null && typeof c === 'object' && typeof r.id === 'string' && typeof r.name === 'string') {
                    kept.push({ id: r.id, name: r.name, private: Boolean(r.private ?? false), member: Boolean(r.member ?? false) });
                }
            }
            return kept;
        }
        const client = SlackChat.client(integration);
        const channels: SlackChannelOption[] = [];
        let cursor: unknown = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            const query: Record<string, unknown> = { types: 'public_channel,private_channel', exclude_archived: 'true', limit: 200 };
            if (typeof cursor === 'string' && cursor !== '') query.cursor = cursor;
            const list = await client.read('conversations.list', query);
            for (const c of asList(list.channels ?? [])) {
                const r = asRecord(c);
                if (c !== null && typeof c === 'object' && typeof r.id === 'string' && typeof r.name === 'string') {
                    channels.push({ id: r.id, name: r.name, private: Boolean(r.is_private ?? false), member: Boolean(r.is_member ?? false) });
                }
            }
            cursor = asRecord(list.response_metadata).next_cursor ?? null;
            if (typeof cursor !== 'string' || cursor === '') break;
        }
        channels.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        await Cache.put(key, channels, now().addMinutes(CHANNELS_MINUTES));

        return channels;
    }

    settingsRules(): Record<string, string[]> {
        return {
            alerts: ['nullable', 'string', 'max:40', 'regex:/^[CG][A-Z0-9]{2,39}$/'],
            deploys: ['nullable', 'string', 'max:40', 'regex:/^[CG][A-Z0-9]{2,39}$/'],
        };
    }

    async settings(integration: Integration, data: Record<string, unknown>): Promise<Record<string, unknown>> {
        const wanted = [data.alerts ?? null, data.deploys ?? null].filter((v) => typeof v === 'string' && v !== '');
        const channels = new Map((wanted.length === 0 ? [] : await this.channels(integration, true)).map((c) => [c.id, c]));
        const out: Record<string, unknown> = {};
        for (const purpose of SlackProvider.PURPOSES) {
            const id = data[purpose] ?? null;
            if (typeof id !== 'string' || id === '') {
                out[purpose] = null;
                continue;
            }
            const channel = channels.get(id);
            if (channel === undefined) {
                throw new IntegrationFailed(Provider.t('The app can’t see that channel. Private channels show once the app is in them: /invite @ServerOS there.'), IntegrationFailed.NOT_FOUND, null, purpose);
            }
            out[purpose] = { id: channel.id, name: channel.name };
        }

        return { ...(integration.settings ?? {}), ...out };
    }

    async sendTest(integration: Integration): Promise<string> {
        const channel = SlackProvider.channel(integration, 'alerts') ?? SlackProvider.channel(integration, 'deploys');
        if (channel === null) throw new IntegrationFailed(Provider.t('Pick a channel for alerts or deploys first.'), IntegrationFailed.INVALID, null, 'alerts');
        const workspace = await integration.related<Workspace>('workspace');
        await SlackChat.client(integration).call('chat.postMessage', {
            channel: channel.id,
            text: 'Test from ServerOS: alerts and deploys for ' + workspace.name + ' will arrive here.',
            blocks: [SlackBlocks.section(':wave: ' + SlackBlocks.escape('Test from ServerOS: alerts and deploys for ' + workspace.name + ' will arrive here, and ' + SlackApp.COMMAND + ' works in any channel.'))],
        });

        return Provider.t('Posted a test message in #:channel.', { channel: channel.name });
    }

    async accountPage(integration: Integration): Promise<Record<string, unknown>> {
        let error: string | null = null;
        let channels: SlackChannelOption[];
        try {
            channels = await this.channels(integration);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            channels = [];
            error = e.message;
        }
        const teamUrl = typeof integration.meta?.team_url === 'string' ? integration.meta.team_url : null;
        const people: Record<string, unknown>[] = [];
        for (const identity of await this.people(integration)) {
            const user = await identity.related<User>('user');
            people.push({ id: identity.id, slack: identity.external_name, member: user.name, avatar: user.avatar, since: identity.created_at?.toIso8601String() ?? null });
        }

        return {
            kind: 'slack',
            team: integration.meta?.team ?? integration.label,
            teamUrl,
            channels,
            channelsError: error,
            alerts: SlackProvider.channel(integration, 'alerts'),
            deploys: SlackProvider.channel(integration, 'deploys'),
            command: SlackApp.COMMAND,
            emailLinking: SlackProvider.emailLinking(integration),
            people,
            posts: await SlackProvider.posts(integration, (post) => SlackBlocks.permalink(teamUrl, post.destination, String(post.message_id ?? ''))),
        };
    }

    private async people(integration: Integration): Promise<ChatIdentity[]> {
        const identities = await ChatIdentity.query().where('workspace_id', integration.workspace_id).where('chat', SlackChat.CHAT).with('user').orderBy('external_name').get();
        const workspace = await integration.related<Workspace>('workspace');
        const out: ChatIdentity[] = [];
        for (const identity of identities) {
            if (await workspace.hasMember(await identity.related<User>('user'))) out.push(identity);
        }
        return out;
    }

    /** The last things posted through the account, newest first. */
    static async posts(integration: Integration, link: (post: ChatPost) => string | null): Promise<Record<string, unknown>[]> {
        const posts = await ChatPost.query().where('integration_id', integration.id).latest('id').limit(15).get();
        return posts.map((post) => ({
            id: post.id,
            subject: post.subject,
            event: post.event,
            state: post.state,
            error: post.error,
            channel: post.destination,
            at: post.created_at?.toIso8601String() ?? null,
            url: post.message_id === null || post.message_id === '' ? null : link(post),
        }));
    }
}
